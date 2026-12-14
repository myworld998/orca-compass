// A synthetic home for the duration of this test process. No account data is used.
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
os.homedir = () => 'C:\\Users\\Example'
syncBuiltinESMExports()
// Offline Chromium test. Supply PLAYWRIGHT_CORE and CHROMIUM_EXE when not on PATH.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createController } from '../controller.mjs'
import { analyze } from '../activity.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXE })
mkdirSync('_proof', { recursive: true })
try {
  for (const [width,theme] of [[240,'light'],[348,'dark'],[420,'light'],[410,'dark']]) {
    const page = await browser.newPage({ viewport: { width, height: 640 }, colorScheme: theme })
    const errors = []
    page.setDefaultTimeout(4000)
    page.on('pageerror', e => errors.push(e.message))
    const data = [
      { key: 'chat1', title: '展览安排', original: '请帮我整理摄影展的最后准备工作。核心目标：确定周末展览的选片、打印和布展清单。\n' + '这里是补充说明。'.repeat(18) },
      { key: 'chat2', title: '展览安排', original: '检查影集配色。<img src=x onerror=alert(1)>' }
    ]
    const store = new Map()
    let index = 0, failAction = ''
    const entries = [], revealed = [], jumps = []
    const emit = text => {
      const seq = entries.length+1
      entries.push({ type:'reply', id:'m'+seq, text, at:Date.now()-120000+seq*5000, seq })
    }
    const source = { read: () => index < 0 ? { status:'inactive', note:'切回聊天' } :
      { status:'ready', note:'', ...data[index] } }
    const c = createController({
      source, reveal: f=>revealed.push(f),
      navigate: (f,check)=>{ assert.equal(check(),true); jumps.push(f); return f.canReveal?'message':'turn' },
      storage: { get: k=>store.get(k), set:(k,v)=>store.set(k,v), delete:k=>store.delete(k) },
      publish: state=>page.evaluate(s=>window.receive?.(s),state), updateBar:()=>{}
    })
    await page.exposeFunction('requestFromOrca', (name,args)=>name===failAction
      ? { ok:false, error:'PRIVATE_EXCEPTION_123' } : c[name](args))
    await page.addInitScript(() => {
      window.orca = { plugin:{
        request:(name,args)=>window.requestFromOrca(name,args),
        on:(_,handler)=>{ window.receive=handler }
      }}
    })
    await page.goto(pathToFileURL(resolve('panel/index.html')).href)
    if (theme==='dark') await page.addStyleTag({ content:
      ':root{--orca-background:#181a1e;--orca-foreground:#e6e9ef;--orca-muted:#282c34;--orca-muted-foreground:#a2adb9;--orca-border:#3a414a;--orca-ring:#34bdae;--orca-primary:#d5ddeb;--orca-primary-foreground:#171d25}' })
    await page.waitForSelector('#edit')
    assert.equal(await page.textContent('#goal-text'),'确定周末展览的选片、打印和布展清单')
    const shot = stage=>page.screenshot({ path: '_proof/115-' + width + '-' + theme + '-' + stage + '.png' })
    // Exercise the painted symbols, not just their outer SVG boxes.
    const checkArtwork = async () => {
      assert.deepEqual(await page.evaluate(() => {
        const issues = []
        const ids = Array.from(document.querySelectorAll('[id]'), e=>e.id)
        if (new Set(ids).size !== ids.length) issues.push('duplicate id')
        for (const u of document.querySelectorAll('svg use')) {
          const ref = u.getAttribute('href')
          if (!/^#art-[a-z-]+$/.test(ref) || !document.getElementById(ref.slice(1))) issues.push(ref)
        }
        for (const svg of document.querySelectorAll('#app svg')) {
          if (svg.getAttribute('aria-hidden') !== 'true') issues.push('exposed decorative icon')
          if (!svg.getClientRects().length) continue
          const box=svg.getBBox()
          if (!(box.width>0 && box.height>0)) issues.push(svg.outerHTML.slice(0,110))
        }
        const dial = document.querySelector('#goal .rose use')
        if (dial.getClientRects().length) {
          const d = dial.getBoundingClientRect()
          const g = document.querySelector('#goal').getBoundingClientRect()
          if (d.top < g.top || d.bottom > g.bottom || d.right > g.right) issues.push('clipped dial')
          for (const el of document.querySelectorAll('#goal-actions button, .goal-head h2, #badge, #goal-text')) {
            if (!el.getClientRects().length) continue
            const r=document.createRange()
            r.selectNodeContents(el)
            if ([...r.getClientRects()].some(b=>b.bottom>d.top && b.top<d.bottom && b.right>d.left))
              issues.push('overlap '+el.id+' @'+innerWidth)
          }
        }
        return issues
      }),[])
    }
    await checkArtwork()
    assert.equal(await page.getAttribute('.mark use','href'),'#art-north')
    assert.equal(await page.locator('#goal-text').innerText(), '确定周末展览的选片、打印和布展清单')
    await shot('auto')
    await page.click('#toggle')
    assert.equal(await page.getAttribute('#toggle','aria-expanded'),'true')
    await page.click('#edit')
    await page.fill('#goal-input','周五前确认装裱方案')
    assert.equal(await page.isVisible('#goal .rose'),false)
    await shot('editing')
    await page.press('#goal-input','Control+Enter')
    await page.waitForSelector('#reset')
    assert.equal(await page.textContent('#goal-text'),'周五前确认装裱方案')
    await checkArtwork()
    await shot('pinned')
    await page.click('#edit')
    await page.fill('#goal-input','未完成的草稿')
    index = 1
    await c.tick()
    assert.equal(await page.inputValue('#goal-input'),'')
    assert.equal(await page.locator('#orig-text img').count(),0)
    assert.equal(await page.isVisible('#reset'),false)
    index = 0
    await c.tick()
    await page.click('#reset')
    await page.click('#reset')
    await page.waitForSelector('#reset',{state:'hidden'})
    const longGoal = '长目标，' + '字'.repeat(396)
    await page.click('#edit')
    await page.fill('#goal-input',longGoal)
    await page.press('#goal-input','Control+Enter')
    await page.waitForSelector('#reset')
    await checkArtwork()
    assert.equal(await page.locator('.goal.long-copy #goal-text').innerText(),longGoal)
    await page.click('#reset')
    await page.click('#reset')
    await page.waitForSelector('#reset',{state:'hidden'})
    await checkArtwork()
    assert.equal(store.size,0)
    const checkFit = async () => {
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll('button'))
        .filter(el=>el.offsetWidth>0).filter(el=>{
          const r=el.getBoundingClientRect()
          return r.left < -0.5 || r.right > innerWidth + 0.5 || el.scrollWidth > el.clientWidth+1
        }).map(el=>el.textContent)),[])
    }
    const waitText = (id,value)=>page.waitForFunction(([id,value])=>
      document.querySelector(id)?.textContent===value,[id,value])
    await page.click('#edit')
    await page.fill('#goal-input','用户目标')
    failAction='save'
    await page.press('#goal-input','Control+Enter')
    await page.waitForSelector('#error')
    assert.doesNotMatch(await page.textContent('#error'),/PRIVATE_EXCEPTION/)
    await page.press('#goal-input','Escape')
    failAction=''
    source.activity = key => key==='chat1' ? analyze(entries,entries.length) : analyze([],0)
    source.target = (key,jumpId)=>source.activity(key).files.find(f=>f.jumpId===jumpId)
    await c.snapshot()
    await waitText('#recap-seen','暂离')
    emit('已选好 18 张照片，完成首轮调色。')
    emit('打印清单已导出。[清单](C:/Users/Example/Documents/展览/打印清单.xlsx) [预览](C:/Users/Example/Documents/展览/长文件名测试-abcdefghijklmnopqrstuvwxy.pdf) [图](C:/Users/Example/Documents/展览/作品.jpg) [说明](E:/展览/灯光说明.md)')
    emit('横版适合入口，竖版适合展柜。你希望封面用横版还是竖版？')
    await c.tick()
    await page.waitForSelector('.decide-item.is-latest')
    assert.equal(await page.locator('.recap-item').count(),3)
    assert.equal(await page.locator('.file-item').count(),3)
    await checkFit()
    await page.click('#memo-edit')
    await page.fill('#memo-input','字'.repeat(1001))
    assert.equal(await page.isDisabled('#memo-save'),true)
    const memo='周五跟印厂确认纸张，先看样张。'
    await page.fill('#memo-input',memo)
    await page.dispatchEvent('#memo-input','keydown',{key:'Enter',ctrlKey:true,isComposing:true})
    await c.snapshot()
    assert.equal(await page.inputValue('#memo-input'),memo)
    assert.equal(await page.isVisible('#memo-form'),true)
    assert.equal(store.has('memo.chat1'),false)
    await page.press('#memo-input','Control+Enter')
    await page.waitForSelector('#memo-form',{state:'hidden'})
    assert.equal(store.get('memo.chat1'),memo)
    await checkFit()
    await checkArtwork()
    assert.deepEqual(await page.locator('.file-top .tag use').evaluateAll(uses=>uses.map(u=>u.getAttribute('href'))),
      ['#art-data','#art-document','#art-picture'])
    assert.equal(await page.getAttribute('.file-jump use','href'),'#art-jump')
    assert.equal(await page.getAttribute('.file-reveal use','href'),'#art-folder')
    // Check the actual swatches instead of the old neutral hover colour.
    const memoButton = page.locator('#memo-edit')
    await page.mouse.move(0,0)
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))))
    const normal = await memoButton.evaluate(el=>getComputedStyle(el).backgroundColor)
    await page.hover('#memo-edit')
    await page.waitForFunction(before=>getComputedStyle(document.querySelector('#memo-edit')).backgroundColor!==before,normal)
    await page.mouse.move(0,0)
    await page.evaluate(()=>window.scrollTo(0,0))
    await page.waitForSelector('#to-goal',{state:'hidden'})
    assert.deepEqual(await page.evaluate(()=>{
      const cards=Array.from(document.querySelectorAll('#view-ready > section'))
      const icons=Array.from(document.querySelectorAll('.sec-head .section-icon'))
      return [cards.length,icons.length,new Set(icons.map(i=>getComputedStyle(i).color)).size,
        getComputedStyle(document.querySelector('#goal')).backgroundImage.includes('gradient')]
    }),[6,4,4,true])
    const swatches=await page.evaluate(()=>{
      const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true})
      function luminance(color) {
        ctx.clearRect(0,0,1,1)
        ctx.fillStyle=color
        ctx.fillRect(0,0,1,1)
        const [r,g,b,a]=ctx.getImageData(0,0,1,1).data
        if (a!==255) throw Error('Expected opaque swatch '+color)
        return [r,g,b].map(x=>x/255).map(x=>x<=.04045 ? x/12.92 : ((x+.055)/1.055)**2.4)
          .reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0)
      }
      return ['#edit','#memo-edit','#decide-count','#recap-seen','#files-count','.file-jump','.file-top .tag','#files-more']
        .map(selector=>{
          const style=getComputedStyle(document.querySelector(selector))
          const f=luminance(style.color), b=luminance(style.backgroundColor)
          return {selector,contrast:(Math.max(f,b)+.05)/(Math.min(f,b)+.05)}
        })
    })
    assert.deepEqual(swatches.filter(s=>s.contrast<4.5),[])
    await page.screenshot({path:'_proof/115-'+width+'-'+theme+'-ready.png',fullPage:true,animations:'disabled'})
    await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
    await page.waitForSelector('#to-goal')
    await checkFit()
    await checkArtwork()
    await page.focus('#to-goal')
    await page.keyboard.press('Enter')
    await page.waitForSelector('#to-goal',{state:'hidden'})
    assert.equal(await page.evaluate(()=>window.scrollY),0)
    assert.equal(await page.evaluate(()=>document.activeElement.id),'goal')
    await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
    await page.click('#to-goal')
    await page.waitForSelector('#to-goal',{state:'hidden'})
    assert.equal(await page.evaluate(()=>window.scrollY),0)
    if (width===420) {
      for (const w of [224,240,280,300,301,320,335,336,337,348,360,375,410,420]) {
        await page.setViewportSize({width:w,height:640})
        await checkFit()
        await checkArtwork()
      }
    }
    assert.equal(jumps.length+revealed.length,0)
    await page.click('.decide-item .mini-link')
    assert.match(await page.textContent('.decide-ctx'),/适合入口/)
    await c.snapshot()
    assert.equal(await page.isVisible('.decide-ctx'),true)
    await page.click('.decide-item .mini-btn')
    await page.waitForSelector('.decide-item.is-done')
    await page.click('.decide-item .mini-btn')
    await page.waitForSelector('.decide-item.is-latest')
    await page.click('#files-more')
    assert.equal(await page.locator('.file-item').count(),4)
    assert.equal(await page.locator('.file-path').count(),0)
    await page.locator('.file-item .mini-link').nth(1).click()
    assert.match(await page.textContent('.file-path'),/abcdefghijkl/)
    await checkFit()
    const firstJump = page.locator('.file-jump').first()
    assert.equal(await firstJump.textContent(),'定位')
    assert.match(await firstJump.getAttribute('aria-label'),/定位到聊天原文 打印清单.xlsx/)
    assert.match(await firstJump.getAttribute('id'),/^compass-jump-chat1-[a-f0-9]{24}$/)
    await firstJump.click()
    await waitText('.jump-notice','已定位到聊天原文。')
    assert.equal(jumps[0].name,'打印清单.xlsx')
    assert.equal(revealed.length,0)
    await page.locator('.file-jump').last().click()
    await waitText('.jump-notice','已回到这轮提问，未找到具体消息。')
    assert.equal(jumps[1].name,'灯光说明.md')
    await checkFit()
    failAction='jump'
    await firstJump.click()
    await waitText('.jump-notice','暂时找不到原文，请回到此聊天后重试。')
    assert.doesNotMatch(await page.textContent('body'),/PRIVATE_EXCEPTION/)
    failAction=''
    await checkFit()
    const folder = page.locator('.file-item .file-reveal').first()
    assert.equal(await folder.textContent(),'文件夹')
    await folder.click()
    await page.waitForSelector('.file-item:first-child .file-reveal:enabled')
    assert.equal(revealed[0].name,'打印清单.xlsx')
    assert.equal(jumps.length,2)
    assert.equal(await page.locator('.file-item:last-child .file-reveal').count(),0)
    await page.click('#recap-seen')
    await waitText('#recap-seen','我回来了')
    await checkFit()
    emit('两款封面都已排版完成。')
    await c.tick()
    assert.equal(await page.locator('.recap-item').count(),0)
    await page.click('#recap-seen')
    await waitText('#recap-seen','已看过')
    assert.equal(await page.textContent('.recap-text'),'两款封面都已排版完成。')
    await page.click('#recap-seen')
    await waitText('#recap-seen','暂离')
    await page.click('#memo-edit')
    await page.fill('#memo-input','不能带到另一个标签的草稿')
    await page.click('#edit')
    await page.fill('#goal-input','短暂离开的目标草稿')
    index=-1
    await c.tick()
    assert.equal(await page.inputValue('#memo-input'),'')
    assert.equal(await page.inputValue('#goal-input'),'')
    index=0
    await c.tick()
    assert.equal(await page.inputValue('#memo-input'),'不能带到另一个标签的草稿')
    assert.equal(await page.inputValue('#goal-input'),'短暂离开的目标草稿')
    await page.press('#goal-input','Escape')
    index=1
    await c.tick()
    assert.equal(await page.inputValue('#memo-input'),'')
    assert.equal(await page.textContent('#memo-text'),'')
    assert.equal(await page.locator('.file-item,.decide-item,.recap-item').count(),0)
    emit('最后三张照片完成了装裱。')
    index=0
    await c.tick()
    await waitText('#recap-label','上次离开后')
    assert.equal(await page.isVisible('#memo-form'),false)
    assert.equal(await page.textContent('#memo-text'),memo)
    assert.equal(await page.textContent('.recap-text'),'最后三张照片完成了装裱。')
    assert.equal(await page.locator('.file-path,.decide-ctx').count(),0)
    await checkFit()
    await page.screenshot({path:'_proof/115-'+width+'-'+theme+'-returned.png',fullPage:true})
    await page.click('#memo-edit')
    await checkFit()
    await page.fill('#memo-input','')
    await page.press('#memo-input','Control+Enter')
    await waitText('#memo-clear','再点一次清空')
    await waitText('#memo-save','确认清空')
    await checkFit()
    assert.equal(store.get('memo.chat1'),memo)
    await page.press('#memo-input','Control+Enter')
    await page.waitForSelector('#memo-form',{state:'hidden'})
    assert.equal(store.has('memo.chat1'),false)
    await page.click('#memo-edit')
    await page.fill('#memo-input','<img src=x onerror=alert(1)>')
    await page.click('#memo-save')
    await page.waitForSelector('#memo-form',{state:'hidden'})
    assert.equal(await page.locator('#memo img').count(),0)
    assert.match(await page.textContent('#memo-text'),/onerror/)
    await page.click('#memo-edit')
    await page.fill('#memo-input','')
    await page.click('#memo-clear')
    await page.click('#memo-save')
    await page.waitForSelector('#memo-form',{state:'hidden'})
    assert.equal(store.has('memo.chat1'),false)
    index = -1
    await c.tick()
    assert.equal(await page.isVisible('#view-ready'),false)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await checkArtwork()
    assert.deepEqual(errors,[])
    await page.close()
    console.log('PASS',width,theme,'goal, return, edit, keyboard, restore, memo, IME, decision, away, switch, files, chat jump, folder, fit, contrast, escaping, artwork')
  }
} finally { await browser.close() }
