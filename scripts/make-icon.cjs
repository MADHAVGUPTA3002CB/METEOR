// Renders build/icon.png (1024x1024) with Electron. Run: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const html = `<!doctype html><html><body style="margin:0;background:transparent">
<div style="position:absolute;left:100px;top:100px;width:824px;height:824px;border-radius:186px;
  background:linear-gradient(180deg,#24685A 0%,#1A4F43 100%);
  box-shadow:0 18px 40px rgba(0,0,0,.28), inset 0 2px 0 rgba(255,255,255,.12)"></div>
<div style="position:absolute;left:100px;top:100px;width:824px;height:824px;display:flex;align-items:center;justify-content:center;
  font-family:'New York',Georgia,serif;font-size:560px;line-height:1;color:#F7F6F3;letter-spacing:-0.02em;padding-bottom:40px;box-sizing:border-box">C</div>
<div style="position:absolute;left:716px;top:604px;width:96px;height:96px;border-radius:50%;background:#E2AE5C"></div>
</body></html>`

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } })
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  await new Promise((r) => setTimeout(r, 600))
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  writeFileSync(join(__dirname, '..', 'build', 'icon.png'), img.resize({ width: 1024, height: 1024 }).toPNG())
  app.quit()
})
