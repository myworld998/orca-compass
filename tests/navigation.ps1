# Windows-only offline fixtures. Never attach to Orca or send user input.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\navigate.ps1')
function Confirm-Chat { throw 'Unexpected scroll on a stationary viewport' }
function New-Box([int]$top,[int]$height) {
  [pscustomobject]@{Current=@{BoundingRectangle=@{Top=$top; Height=$height; IsEmpty=$false}}}
}
$chat = New-Box 60 800
$scroll = $null
if (!(Move-IntoView (New-Box 810 30))) { throw 'Visible single-screen result rejected' }
if (Move-IntoView (New-Box 880 30)) { throw 'Offscreen result reported visible' }
$scroll = [pscustomobject]@{Current=@{VerticallyScrollable=$true;VerticalScrollPercent=100.0;VerticalViewSize=15.0}}
if (!(Move-IntoView (New-Box 835 26))) { throw 'Last line at the bottom rejected' }
$scroll.Current.VerticalScrollPercent = 99.99
if (!(Move-IntoView (New-Box 845 14))) { throw 'Small visible link rejected' }
$chat = New-Box 60 0
if (Move-IntoView (New-Box 60 18)) { throw 'Zero-height pane reported visible' }
$request = @{workspace=$null}
if ($null -ne (Find-Change)) { throw 'Unknown workspace matched a diff' }
'PASS no scrollbar, offscreen, bottom line, short link, zero viewport, missing workspace'
