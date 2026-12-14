# One click only. Read fixed UI Automation properties, never execute a message,
# invoke a file/link, synthesize keys, change focus, or use the clipboard.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$ae = [System.Windows.Automation.AutomationElement]
$ct = [System.Windows.Automation.ControlType]
$tree = [System.Windows.Automation.TreeScope]::Descendants
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker

function Find-Elements($root,$property,$value) {
  $root.FindAll($tree,[System.Windows.Automation.PropertyCondition]::new($property,$value))
}

function Confirm-Chat {
  # The ID binds this live panel to both the selected chat and the file mention.
  $buttons = @(Find-Elements $panel $ae::AutomationIdProperty $request.button)
  if ($buttons.Count -ne 1 -or $buttons[0].Current.ControlType -ne $ct::Button -or
      $thread.Current.IsOffscreen -or $panel.Current.IsOffscreen) { throw 'changed' }
  [Console]::WriteLine('check')
  if ([Console]::ReadLine() -ne 'ok') { throw 'changed' }
}

function Find-Row($labels, $userRow = $false) {
  foreach ($label in $labels) {
    $matchesAtTime = @(foreach ($stamp in Find-Elements $chat $ae::NameProperty $label) {
      try {
        if ($stamp.Current.ClassName -notlike '*tabular-nums*') { continue }
        $footer = $walker.GetParent($stamp)
        if (!$footer) { continue }
        $row = $walker.GetParent($footer)
        $class = $row.Current.ClassName
      } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
      if (($userRow -and $class -like 'group relative flex flex-col *items-end*') -or
          (!$userRow -and $class -like 'group relative max-w-full select-text *')) { $row }
    })
    if ($matchesAtTime.Count) { return $matchesAtTime }
  }
}

function Find-Reply {
  $rows = @(Find-Row $request.source)
  foreach ($row in $rows) {
    # A Markdown label can be completely different from the filename.
    foreach ($link in Find-Elements $row $ae::ControlTypeProperty $ct::Hyperlink) {
      $value = $null
      if (!$link.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$value)) { continue }
      if ($value.Current.Value -match '#orca-native-chat-file=(.+)$') {
        $href = [Uri]::UnescapeDataString($Matches[1]).Replace('/','\') -replace '(:\d+(:\d+)?|#L\d+(-L?\d+)?)$',''
        if ($href -eq $request.path) { return $link }
      }
    }
    foreach ($text in Find-Elements $row $ae::ControlTypeProperty $ct::Text) {
      if ($text.Current.Name.Replace('/','\').Contains($request.path,[StringComparison]::OrdinalIgnoreCase)) {
        return $text
      }
    }
  }
  # Some renderers abbreviate the path. A single dated reply is still a valid
  # target. Never guess between two replies with the same timestamp.
  if ($rows.Count -eq 1) { return $rows[0] }
}

function Find-Change {
  if ([string]::IsNullOrWhiteSpace($request.workspace)) { return }
  $rows = @(Find-Row $request.reply)
  # During an active turn Orca may already show its changes while the final
  # reply has no timestamp yet. Stay below the dated, last personal message.
  if (!$rows.Count -and $request.index -eq $request.count -and $request.index -gt 0) {
    $rows = @(Find-Row $request.start $true)
  }
  if ($rows.Count -ne 1) { return }
  $after = $rows[0].Current.BoundingRectangle.Top
  $end = @(Find-Row $request.end $true)
  if ($end.Count -gt 1) { return }
  $before = if ($end.Count -eq 1) { $end[0].Current.BoundingRectangle.Top } else { [double]::PositiveInfinity }
  $prefix = $request.workspace.Replace('/','\').TrimEnd('\')+'\'
  if (!$request.path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { return }
  $relative = $request.path.Substring($prefix.Length)
  $name = [IO.Path]::GetFileName($relative)
  $dir = $relative.Substring(0,$relative.Length-$name.Length).Replace('\','/')
  $expected = ($name+' '+$dir).TrimEnd()
  $items = @(foreach ($item in Find-Elements $chat $ae::ControlTypeProperty $ct::Button) {
    $control = $item.Current
    if ($control.BoundingRectangle.Top -lt $after -or $control.BoundingRectangle.Top -ge $before) { continue }
    $title = $control.Name.Replace('\','/')
    if ($title -notmatch '^(打开文件|Open file)[:：]\s*(.+)$') { continue }
    $tail = $Matches[2]
    if ($tail -eq $expected -or ($tail.StartsWith($expected+' ',[StringComparison]::OrdinalIgnoreCase) -and
        !$tail.Substring($expected.Length).Contains('/'))) { $item }
  })
  if ($items.Count -eq 1) { return $items[0] }
}

function Get-SourceElement {
  try {
    if ($request.diff) { return Find-Change }
    return Find-Reply
  } catch [System.Windows.Automation.ElementNotAvailableException] { return }
}

function Move-IntoView($item) {
  for ($i=0; $i -le 3; $i++) {
    $box = $chat.Current.BoundingRectangle
    $target = $item.Current.BoundingRectangle
    if ($box.IsEmpty -or $box.Height -le 0 -or $target.IsEmpty -or $target.Height -le 0) { return $false }
    $offset = $target.Top - $box.Top
    $visible = $offset -ge -2 -and ($offset + [Math]::Min([double]$target.Height,24.0)) -le ($box.Height + 2)
    if (!$scroll -or $i -eq 3) { return $visible }
    $state = $scroll.Current
    if ($visible -and ($i -gt 0 -or $offset -lt $box.Height * 0.58 -or
        $state.VerticalScrollPercent -ge 99.5)) { return $true }
    if (!$state.VerticallyScrollable -or $state.VerticalViewSize -le 0 -or $state.VerticalViewSize -ge 100) {
      return $visible
    }
    $extent = $box.Height * (100 / $state.VerticalViewSize - 1)
    $pct = $state.VerticalScrollPercent + ($offset - $box.Height * 0.28) * 100 / $extent
    Confirm-Chat
    $scroll.SetScrollPercent(-1,[Math]::Clamp([double]$pct,0.0,100.0))
    Start-Sleep -Milliseconds 195
  }
  return $false
}

function Select-Question([int]$index) {
  if ($index -lt 1 -or $index -gt $request.count) { return $false }
  $count = [int]$request.count
  $ticks = @(foreach ($button in Find-Elements $thread $ae::ControlTypeProperty $ct::Button) {
    try {
      $info = $button.Current
      if ($info.ClassName -like 'flex w-full shrink-0 cursor-pointer items-center *' -and
         ($info.Name.StartsWith("第 $index 条消息，共 $count 条：") -or
          $info.Name.StartsWith("Message $index of $($count): ")) -and
          $walker.GetParent($button).Current.ClassName -like 'group/rail *') { $button }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
  })
  if ($ticks.Count -ne 1) { return $false }
  Confirm-Chat
  $ticks[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Start-Sleep -Milliseconds 360
  return $true
}

function Invoke-ChatNavigation {
  Confirm-Chat
  # Most clicks only need a local scroll. In virtualized conversations load
  # the source turn, then try its other end if the response is very long.
  $item = Get-SourceElement
  if ($item -and (Move-IntoView $item)) { return 'message' }
  if (!$request.start.Count -or $request.index -lt 1) { return }
  foreach ($index in @($request.index,($request.index+1))) {
    if (!(Select-Question $index)) { continue }
    for ($i=0; $i -lt 3; $i++) {
      $item = Get-SourceElement
      if ($item -and (Move-IntoView $item)) { return 'message' }
      Start-Sleep -Milliseconds 125
    }
  }
  $turn = @(Find-Row $request.start $true)
  if (!$turn.Count -and (Select-Question $request.index)) { $turn = @(Find-Row $request.start $true) }
  if ($turn.Count -eq 1 -and (Move-IntoView $turn[0])) { return 'turn' }
}

# Dot-sourcing exposes the functions to the offline geometry regression tests.
if ($MyInvocation.InvocationName -eq '.') { return }
try {
  $request = [Console]::ReadLine() | ConvertFrom-Json
  if ($request.button -notmatch '^compass-jump-[0-9a-f]{40}-[0-9a-f]{24}$') { exit 1 }
  $exe = Join-Path $env:LOCALAPPDATA 'Programs\orca\Orca.exe'
  $windows = @(Get-Process -Name Orca | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -eq $exe })
  if ($windows.Count -ne 1) { exit 1 }
  $app = $ae::FromHandle($windows[0].MainWindowHandle)
  $panels = @(Find-Elements $app $ae::NameProperty '会话指南针' |
    Where-Object { $_.Current.ControlType -eq $ct::Document -and !$_.Current.IsOffscreen })
  $threads = @(Find-Elements $app $ae::ControlTypeProperty $ct::Group |
    Where-Object { $_.Current.ClassName -like 'native-chat-appearance *' -and !$_.Current.IsOffscreen })
  if ($panels.Count -ne 1 -or $threads.Count -ne 1) { exit 1 }
  $panel = $panels[0]
  $thread = $threads[0]
  $views = @(Find-Elements $thread $ae::ControlTypeProperty $ct::Group |
    Where-Object { $_.Current.ClassName -like '*scrollbar-sleek-contained*' -and $_.Current.Name -in '对话','Conversation' })
  if ($views.Count -ne 1) { exit 1 }
  $chat = $views[0]
  $scroll = $null
  [void]$chat.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern,[ref]$scroll)
  $landed = Invoke-ChatNavigation
  if ($landed -in 'message','turn') { [Console]::WriteLine($landed); exit 0 }
  exit 1
} catch { exit 1 }
