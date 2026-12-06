const puppeteer = require('puppeteer-core');
const http = require('http');

(async () => {
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: process.env.FIREFOX_BIN || '/Applications/Firefox.app/Contents/MacOS/firefox',
    userDataDir: __dirname + '/ff-profile',
    headless: false,
    defaultViewport: null,
  });
  const pages = await browser.pages();
  let page = pages[pages.length - 1];

  const shot = async (name) => {
    await page.screenshot({ path: __dirname + '/' + name, fullPage: false });
    return 'SHOT ' + name;
  };

  http
    .createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        try {
          const fn = new Function(
            'page', 'browser', 'shot', 'setPage',
            'return (async () => {' + body + '})()'
          );
          const result = await fn(page, browser, shot, (p) => (page = p));
          res.end(JSON.stringify({ ok: true, result }, null, 1));
        } catch (e) {
          res.end(JSON.stringify({ ok: false, error: String((e && e.stack) || e) }));
        }
      });
    })
    .listen(8765, '127.0.0.1', () => console.log('DRIVER_READY on 8765'));

  browser.on('disconnected', () => process.exit(0));
})().catch((e) => {
  console.error('LAUNCH_FAIL', e);
  process.exit(1);
});
