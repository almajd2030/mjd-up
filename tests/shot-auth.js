const puppeteer=require('puppeteer-core');
(async()=>{
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage']});
 const p=await b.newPage(); await p.setViewport({width:412,height:900,deviceScaleFactor:2,isMobile:true,hasTouch:true});
 await p.goto('http://127.0.0.1:8791/',{waitUntil:'networkidle0'});
 await p.waitForSelector('#auth',{visible:true});
 await new Promise(r=>setTimeout(r,700));
 await p.screenshot({path:__dirname+'/shots/00-auth.png'});
 await b.close();
})();
