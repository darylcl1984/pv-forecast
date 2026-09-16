const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const os=require('node:os');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const date='2026-09-16';
const fixedNow=`${date}T01:30:00Z`; // 11:30 in Sydney, independent of the machine clock.
const chartURL='https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
const fonts=process.env.FONT_FIXTURE_PATH?JSON.parse(fs.readFileSync(process.env.FONT_FIXTURE_PATH,'utf8')):null;
const screenshotDir=process.env.SCREENSHOT_DIR||path.join(os.tmpdir(),'pv-forecast-preview');
fs.mkdirSync(screenshotDir,{recursive:true});
function fixture(days=7) {
  const data={utc_offset_seconds:36000,hourly:{time:[],global_tilted_irradiance:[],cloud_cover:[]},daily:{time:[],sunrise:[],sunset:[],temperature_2m_min:[],temperature_2m_max:[],weather_code:[]}};
  for(let day=0;day<days;day++){
    const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+day);const iso=d.toISOString().slice(0,10);
    data.daily.time.push(iso);data.daily.sunrise.push(iso+'T06:03');data.daily.sunset.push(iso+'T17:49');data.daily.temperature_2m_min.push(12+day%3);data.daily.temperature_2m_max.push(23+day%4);data.daily.weather_code.push([1,0,3,2,1,61,0][day%7]);
    for(let h=0;h<24;h++){
      data.hourly.time.push(`${iso}T${String(h).padStart(2,'0')}:00`);
      const factor=[1,.9,.55,.82,.95,.36,.93][day%7];
      data.hourly.global_tilted_irradiance.push(Math.max(0,Math.sin(((h-.5)-6)/12*Math.PI))*840*factor*(h>6&&h<=18?1:0));
      data.hourly.cloud_cover.push(Math.round(20+Math.sin(h/2)*15+day*4));
    }
  }
  return data;
}
const config={lat:-33.86,lon:151.2,systemKw:10,inverterKw:8,pr:.8,tilt:22.5,azimuth:180,forecastDays:7,evThreshold:4,locationName:'Sydney, NSW',configured:true,presets:[]};
const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const relative=pathname.replace(/^\/pv-forecast\//,'')||'index.html',file=path.resolve(root,relative);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',file.endsWith('.html')?'text/html':file.endsWith('.js')?'application/javascript':file.endsWith('.png')?'image/png':'application/json');res.end(fs.readFileSync(file));
});
(async()=>{
  const chart=process.env.CHART_JS_PATH?fs.readFileSync(process.env.CHART_JS_PATH):Buffer.from(await(await fetch(chartURL)).arrayBuffer());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/pv-forecast/`;
  const browser=await chromium.launch({headless:true});
  try {
    const context=await browser.newContext({serviceWorkers:'block',isMobile:true,hasTouch:true,viewport:{width:390,height:844},deviceScaleFactor:1});
    await context.addInitScript(({config,fixedNow})=>{
      const OriginalDate=Date;globalThis.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixedNow]));}static now(){return new OriginalDate(fixedNow).getTime();}};
      localStorage.setItem('solar-forecast-config',JSON.stringify(config));
    },{config,fixedNow});
    let apiMode='ok', resolveApi, apiCount=0;
    const attack='<img src=x onerror="globalThis.pwned=1">';
    await context.route('https://**/*',async route=>{
      const u=route.request().url();
      if(u===chartURL)return route.fulfill({body:chart,contentType:'application/javascript',headers:{'access-control-allow-origin':'*'}});
      if(u.startsWith('https://api.open-meteo.com/')){
        apiCount++;
        if(apiMode==='offline')return route.abort();
        if(apiMode==='hold')await new Promise(resolve=>{resolveApi=resolve;});
        const days=Number(new URL(u).searchParams.get('forecast_days'));
        return route.fulfill({json:fixture(days)});
      }
      if(u.startsWith('https://photon.komoot.io'))return route.fulfill({json:{features:[{properties:{name:attack,state:'NSW',country:'Australia'},geometry:{coordinates:[151.2,-33.86]}}]}});
      if(fonts && u.startsWith('https://fonts.googleapis.com/'))return route.fulfill({body:fonts.css,contentType:'text/css'});
      if(fonts?.assets[u])return route.fulfill({body:Buffer.from(fonts.assets[u],'base64'),contentType:'font/woff2',headers:{'access-control-allow-origin':'*'}});
      return route.abort();
    });
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url);await page.waitForFunction(()=>document.querySelectorAll('.day-card').length===7 && !document.getElementById('refreshBtn').disabled);
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:path.join(screenshotDir,'mobile.png'),fullPage:true});
    for(const size of [{width:390,height:844},{width:375,height:667},{width:360,height:740},{width:320,height:568}]){
      await page.setViewportSize(size);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const dimensions=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,height:innerHeight,scrollHeight:document.documentElement.scrollHeight}));
      if(dimensions.scrollWidth>size.width)console.log(dimensions,await page.evaluate(()=>[...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth && !el.closest('.weekly-scroll,dialog')).map(el=>({tag:el.tagName,cls:el.className,right:el.getBoundingClientRect().right}))));
      assert.ok(dimensions.scrollWidth<=size.width,`Horizontal overflow at ${size.width}`);
      if(size.height>=667)assert.ok(dimensions.scrollHeight<=size.height,`Dashboard exceeds one screen at ${size.width}×${size.height}: ${dimensions.scrollHeight}`);
      assert.ok(await page.locator('#headerGear').evaluate(el=>el.getBoundingClientRect().height)>=44);
      console.log('PASS phone layout',size,dimensions);
      if(size.width===375)await page.screenshot({path:path.join(screenshotDir,'mobile-compact.png'),fullPage:true});
    }
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.locator('.day-name').first().textContent(),'Today');
    assert.equal(await page.locator('.day-name').nth(1).textContent(),'Tomorrow');
    assert.match(await page.locator('#evLabel').textContent(),/Charge now/);
    assert.equal(await page.locator('#nowLabel').textContent(),'Estimated now');
    assert.equal(await page.evaluate(()=>chart.data.datasets[1].hidden),false);
    assert.equal(await page.locator('#chartDetails').getAttribute('aria-pressed'),'true');
    assert.ok(await page.locator('.charge-badge.good').count()>0);
    assert.match(await page.locator('.charge-badge.good').first().textContent(),/h/);
    assert.equal(await page.locator('.day-card').nth(2).locator('.charge-badge').getAttribute('class'),'charge-badge none');
    const chartPixels=await page.evaluate(()=>{
      function sample(x,y){return [...chart.ctx.getImageData(Math.round(chart.scales.x.getPixelForValue(x)),Math.round(chart.scales.y.getPixelForValue(y)),1,1).data];}
      const above=sample(14,7),under=sample(14,2),limitBand=sample(14,9);
      renderChart(allDays[0],true,siteNowH(),null);
      const withoutAbove=sample(14,7),withoutUnder=sample(14,2);
      renderSelectedDay();return {above,under,limitBand,withoutAbove,withoutUnder};
    });
    assert.deepEqual(chartPixels.above,chartPixels.withoutAbove,'Charging shading must not extend above the solar curve');
    assert.notDeepEqual(chartPixels.under,chartPixels.withoutUnder,'Charging shading must appear under the solar curve');
    assert.ok(chartPixels.limitBand[3]>0,'The area above inverter capacity must be shaded');
    const capacityScale=await page.evaluate(()=>chart.scales.y.max);
    await page.locator('.day-card').nth(2).click();assert.equal(await page.evaluate(()=>chart.scales.y.max),capacityScale);
    await page.locator('.day-card').first().click();
    await page.locator('#chartDetails').click();assert.equal(await page.locator('#chartDetails').getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(()=>chart.options.scales.y1.display),false);
    assert.equal(await page.evaluate(()=>chart.scales.y.max),capacityScale);
    await page.locator('#chartDetails').click();
    const canvasBox=await page.locator('#solarChart').boundingBox();
    await page.touchscreen.tap(canvasBox.x+canvasBox.width*.45,canvasBox.y+canvasBox.height*.5);
    await page.waitForFunction(()=>document.getElementById('chartReadout').textContent.includes('kW') && !document.getElementById('chartReadout').textContent.startsWith('Peak'));
    assert.match(await page.locator('#chartReadout').textContent(),/kW/);
    const beforeDrag=await page.locator('#chartReadout').textContent();
    const touchSession=await context.newCDPSession(page);
    await touchSession.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:canvasBox.x+90,y:canvasBox.y+80}]});
    await touchSession.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:canvasBox.x+180,y:canvasBox.y+80}]});
    await touchSession.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.match(await page.locator('#chartReadout').textContent(),/kW/);
    await page.waitForFunction(before=>document.getElementById('chartReadout').textContent!==before,beforeDrag);
    await touchSession.detach();
    await page.locator('#solarChart').focus();await page.keyboard.press('ArrowRight');assert.match(await page.locator('#chartReadout').textContent(),/kW/);
    await page.locator('.day-card').nth(1).click();assert.equal(await page.locator('#remainingLabel').textContent(),'Forecast peak');
    await page.locator('.day-card').first().click();
    apiMode='hold';await page.locator('#refreshBtn').click();await page.waitForFunction(()=>document.getElementById('refreshBtn').disabled);
    assert.equal(await page.locator('#loadingOverlay').isVisible(),false);assert.equal(await page.locator('#solarChart').isVisible(),true);
    while(!resolveApi)await new Promise(r=>setTimeout(r,10));resolveApi();apiMode='ok';await page.waitForFunction(()=>!document.getElementById('refreshBtn').disabled);
    apiMode='offline';await page.locator('#refreshBtn').click();await page.waitForFunction(()=>document.getElementById('freshness').textContent.startsWith('Offline'));
    assert.equal(await page.locator('#solarChart').isVisible(),true);apiMode='ok';
    await page.locator('#headerGear').click();assert.equal(await page.locator('#configPanel').evaluate(el=>el.open),true);
    await page.screenshot({path:path.join(screenshotDir,'settings.png'),fullPage:true});
    await page.locator('#systemGuide summary').click();
    await page.locator('#panelCount').fill('18');await page.locator('#panelWatts').fill('440');
    assert.equal(await page.locator('#panelSizeResult').textContent(),'7.92');
    await page.screenshot({path:path.join(screenshotDir,'guide-size.png'),fullPage:true});
    await page.locator('#usePanelSize').click();
    assert.equal(await page.locator('#cfgSystem').inputValue(),'7.92');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).systemKw),10);
    await page.locator('#panelCount').fill('1.5');assert.equal(await page.locator('#usePanelSize').isDisabled(),true);
    await page.locator('#guideFormulaTab').click();
    await page.locator('#exampleSun').fill('100');
    assert.equal(await page.locator('#formulaOutput').textContent(),'6.336');
    await page.evaluate(()=>{document.getElementById('cfgInverter').value='5';document.getElementById('cfgInverter').dispatchEvent(new Event('input'));});
    assert.equal(await page.locator('#formulaOutput').textContent(),'5');assert.match(await page.locator('#formulaMessage').textContent(),/clipped/);
    await page.screenshot({path:path.join(screenshotDir,'guide-formula.png'),fullPage:true});
    await page.locator('#guideCalibrateTab').click();
    await page.locator('#calibrationForecast').fill('90');await page.locator('#calibrationActual').fill('81');
    assert.equal(await page.locator('#calibrationResult').textContent(),'0.72');
    await page.screenshot({path:path.join(screenshotDir,'guide-calibration.png'),fullPage:true});
    await page.locator('#useCalibration').click();await page.locator('#useCalibration').click();
    assert.equal(await page.locator('#cfgPR').inputValue(),'0.72');
    assert.equal(await page.locator('#calibrationBasePR').inputValue(),'0.8');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).pr),.8);
    for(const [id,value] of [['calibrationDays','2'],['calibrationDays','3'],['calibrationForecast','0'],['calibrationForecast','90'],['calibrationActual','180'],['calibrationActual','']]){
      await page.locator('#'+id).fill(value);
      if(value!=='3' && value!=='90')assert.equal(await page.locator('#useCalibration').isDisabled(),true);
    }
    assert.ok(await page.locator('#applyBtn').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.locator('#configClose').click();await page.locator('#headerGear').click();
    assert.equal(await page.locator('#cfgSystem').inputValue(),'10');assert.equal(await page.locator('#cfgPR').inputValue(),'0.8');
    assert.equal(await page.locator('#systemGuide').evaluate(el=>el.open),false);
    console.log('PASS: panel sizing, live formula, inverter cap, calibration validation, repeated apply and draft cancellation.');
    await page.locator('#cfgSystem').fill('-1');await page.locator('#applyBtn').click();
    assert.equal(await page.locator('#configPanel').evaluate(el=>el.open),true);assert.equal(await page.locator('#cfgSystem').getAttribute('aria-invalid'),'true');
    await page.locator('#cfgSystem').fill('6.6');await page.locator('#configClose').click();
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).systemKw),10);
    await page.locator('#headerGear').click();assert.equal(await page.locator('#cfgSystem').inputValue(),'10');
    await page.locator('#addressInput').fill('Sydney');await page.locator('.ac-name').waitFor();
    assert.equal(await page.locator('#acList img').count(),0);assert.equal(await page.evaluate(()=>globalThis.pwned),undefined);
    await page.locator('.ac-name').click();assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).locationName),'Sydney, NSW');
    await page.locator('#cfgSystem').fill('6.6');await page.locator('#advancedSettings summary').click();await page.locator('#cfgDays').fill('3');
    await page.locator('#applyBtn').click();await page.waitForFunction(()=>document.querySelectorAll('.day-card').length===3);
    assert.equal(await page.locator('#configPanel').evaluate(el=>el.open),false);assert.equal(await page.locator('#outlookTitle').textContent(),'3-day outlook');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).systemKw),6.6);
    assert.equal(await page.evaluate(()=>globalThis.pwned),undefined);
    // Early morning remains fully plotted; all charge windows are still upcoming.
    await page.evaluate(()=>{utcOffsetSeconds=2*3600;renderSelectedDay();});
    assert.ok(await page.evaluate(()=>chart.data.datasets[0].data.some(p=>p.y>0)));
    await page.evaluate(()=>{utcOffsetSeconds=10*3600;});
    await page.setViewportSize({width:1280,height:900});await page.evaluate(()=>{config={...config,systemKw:10,forecastDays:7,locationName:'Sydney, NSW'};});
    await page.locator('#refreshBtn').click();await page.waitForFunction(()=>!document.getElementById('refreshBtn').disabled);
    await page.screenshot({path:path.join(screenshotDir,'desktop.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    await page.locator('#headerGear').click();await page.locator('#systemGuide summary').click();
    await page.locator('#panelCount').fill('18');await page.locator('#panelWatts').fill('440');await page.locator('#usePanelSize').click();
    await page.locator('#guideCalibrateTab').click();await page.locator('#calibrationForecast').fill('90');await page.locator('#calibrationActual').fill('81');await page.locator('#useCalibration').click();
    await page.locator('#applyBtn').click();await page.waitForFunction(()=>!document.getElementById('refreshBtn').disabled);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).systemKw),7.92);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('solar-forecast-config')).pr),.72);
    console.log('PASS: calculator values persist through the explicit settings save.');
    console.log('PASS: chart controls, day navigation, quiet refresh, offline fallback, draft cancellation, validation, stored settings, XSS protection.');
    const firstRun=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
    await firstRun.route('https://**/*',r=>r.abort());const first=await firstRun.newPage();await first.goto(url);
    assert.equal(await first.locator('#configPanel').evaluate(el=>el.open),true);
    await first.locator('#applyBtn').click();assert.match(await first.locator('#settingsError').textContent(),/Choose a location/);
    await first.locator('#configClose').click();assert.equal(await first.locator('#emptyAction').isVisible(),true);
    await first.locator('#headerGear').click();
    await firstRun.grantPermissions(['geolocation']);await firstRun.setGeolocation({latitude:37.77,longitude:-122.42});
    await first.locator('#useLocationBtn').click();await first.waitForFunction(()=>document.getElementById('selectedLocation').textContent.includes('37.77'));
    assert.equal(await first.locator('#cfgDirection').inputValue(),'0');
    await first.locator('#cfgDirection').selectOption('-90');
    await first.locator('#useLocationBtn').click();await first.waitForFunction(()=>!document.getElementById('useLocationBtn').disabled);
    assert.equal(await first.locator('#cfgDirection').inputValue(),'-90');
    await first.keyboard.press('Escape');assert.equal(await first.locator('#configPanel').evaluate(el=>el.open),false);
    console.log('PASS: first-run setup, no-location validation, explicit GPS, hemisphere defaults, preserved custom direction, Escape dismissal.');
    apiMode='offline';await page.locator('#headerGear').click();
    await page.evaluate(()=>{draft.lat=-37.81;draft.lon=144.96;draft.locationName='Melbourne';});
    await page.locator('#applyBtn').click();await page.waitForFunction(()=>!document.getElementById('refreshBtn').disabled);
    assert.equal(await page.locator('#dailyKwh').textContent(),'—');
    assert.doesNotMatch(await page.locator('#evLabel').textContent(),/Charge now/);
    assert.equal(await page.locator('#errorMsg').isVisible(),true);
    console.log('PASS: a changed setup never retains a previous location’s charging advice after a failed fetch.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
