// Run with Playwright and sharp installed. Set TEST_BROWSER to a Chromium
// executable that supports unpacked extensions. The test uses a fresh profile.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const out=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'wtd222-'));
const dir=path.resolve(process.env.TEST_EXTENSION||path.join(__dirname,'..'));
async function main(){
 const images=[];
 for(let i=0;i<3;i++)images.push(await require('sharp')(require('node:crypto').randomBytes(3900000),
     {raw:{width:1300,height:1000,channels:3}}).png().toBuffer());
 const server=require('node:http').createServer((req,res)=>{
   const m=req.url.match(/^\/(\d)\.png$/);
   if(m){res.setHeader('Content-Type','image/png');res.end(images[+m[1]]);return;}
   res.setHeader('Content-Type','text/html; charset=utf-8');
   res.end('<!doctype html><title>本地验证</title><article><h1>图文测试</h1>'+
    images.map((_,i)=>'<p>第'+(i+1)+'张配图，检查暂存空间和导出。</p><img width="160" height="125" src="/'+i+'.png">').join('')+'<p>正文结束</p></article>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 server.unref();
 const ctx=await chromium.launchPersistentContext('',{executablePath:process.env.TEST_BROWSER,headless:true,acceptDownloads:true,
  ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
 ctx.setDefaultTimeout(15000);
 ctx.on('weberror',e=>console.error('page error',e.error().message));
 const open=async url=>{const p=await ctx.newPage();await p.goto(url);return p};
 try{
   console.log('Results',out,ctx.browser()?.version());
   const w=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
   const base=new URL('.',w.url()).href;
   assert.equal(await w.evaluate(()=>chrome.runtime.getManifest().version),'2.2.2');
   const legacy={text:'已有记录\n旧版正文',images:[],tables:[],timestamp:100};
   await w.evaluate(legacy=>chrome.storage.local.set({uiLanguage:'zh',temporaryStorage:[legacy],imageFormat:'png',imageMaxWidth:1300,imageMaxHeight:1000}),legacy);
   const o=await open(base+'options.html');
   const state=()=>o.evaluate(()=>chrome.storage.local.get(['temporaryStorage','mediaBytes','libraryRevision']));
   const waitStorage=async (key,value)=>{
      for(let i=0;i<200;i++){
         if(await o.evaluate(async key=>(await chrome.storage.local.get(key))[key],key)===value)return;
         await o.waitForTimeout(100);
      }
      console.log('status',await p.evaluate(()=>document.querySelector('#doc-export-ui-host').shadowRoot.textContent.trim().slice(-140)));
      throw Error('Timeout waiting for '+key+'='+value);
   };
   const setLimit=async n=>{
      await o.selectOption('#storageLimit',String(n));
      await o.waitForFunction(n=>document.querySelector('#space').textContent.includes('/ '+n+' MB'),n);
   };
   await o.waitForFunction(()=>document.querySelector('#space').textContent.includes('/ 100 MB'));
   const p=await open('http://127.0.0.1:'+server.address().port+'/');
   await p.waitForSelector('#doc-export-ui-host',{state:'attached'});
   await p.waitForFunction(()=>[...document.images].every(im=>im.naturalWidth));
   const select=()=>p.evaluate(()=>{
     const r=document.createRange();r.selectNodeContents(document.querySelector('article'));
     getSelection().removeAllRanges();getSelection().addRange(r);
   });
   await p.waitForTimeout(400);
   await select();
   await p.evaluate(()=>document.querySelector('article').dispatchEvent(new MouseEvent('mouseup',{bubbles:true,clientX:240,clientY:200})));
   await p.locator('[data-action-type=store]').click();
   await waitStorage('libraryRevision',1);
   const saved=await state();
   const item=saved.temporaryStorage[1];
   assert.deepEqual(saved.temporaryStorage[0],legacy);
   console.log('saved',item.images.length,saved.mediaBytes);
   assert.equal(item.images.length,3);
   assert(saved.mediaBytes>10*1024*1024);
   assert(item.images.every(im=>im.mediaId&&!im.data));
   await o.waitForFunction(()=>!document.querySelector('#space').textContent.includes(' 0.0 /'));
   await o.screenshot({path:out+'/settings.png'});
   await setLimit(10);
   const blocked=await o.evaluate(()=>chrome.runtime.sendMessage({action:'saveText',text:'超过上限'}));
   assert.equal(blocked.error,'quota');
   assert.deepEqual(await state(),saved);
   await p.locator('.doc-export-toolbar-toggle').click();
   await p.locator('.doc-export-toolbar-drawer .doc-export-toolbar-btn').nth(1).click();
   const panel=p.locator('.content-panel');
   await panel.locator('img[title="编辑"]').last().evaluate(el=>el.click());
   const modal=p.locator('.doc-export-edit-modal');
   await p.waitForFunction(()=>document.querySelector('#doc-export-ui-host').shadowRoot.querySelectorAll('.doc-export-edit-modal img[src^="data:image"]').length===3);
   await modal.locator('textarea').fill((await modal.locator('textarea').inputValue())+'\n编辑完成');
   await modal.getByText('保存',{exact:true}).click();
   await waitStorage('libraryRevision',2);
   assert((await state()).temporaryStorage[1].text.includes('编辑完成'));
   // Storage is updated before the edited row replaces the old DOM.
   await modal.waitFor({state:'detached'});
   await panel.getByText('编辑完成',{exact:false}).waitFor({state:'attached'});
   const download=p.waitForEvent('download',{timeout:60000});
   await panel.locator('img[title="导出此文章"]').last().evaluate(el=>el.click());
   await (await download).saveAs(out+'/result.docx');
   execFileSync('python3',['-c',`import zipfile,sys
with zipfile.ZipFile(sys.argv[1]) as z:
 assert z.testzip() is None
 media=[n for n in z.namelist() if n.startswith('word/media/') and not n.endswith('/')]
 assert len(media)==3,media
 assert sum(z.getinfo(n).file_size for n in media)==int(sys.argv[2])
 assert '编辑完成' in z.read('word/document.xml').decode()
`,out+'/result.docx',String(saved.mediaBytes)]);
   console.log('PASS selection, above 10 MiB, quota, edit, DOCX');
   await setLimit(100);
   await p.bringToFront();
   await p.evaluate(()=>document.querySelector('h1').textContent='另一篇文章');
   await select();
   await p.keyboard.press('Control+Shift+s');
   await waitStorage('libraryRevision',3);
   assert.equal((await state()).mediaBytes,2*saved.mediaBytes);
   await p.keyboard.press('Control+Shift+z');
   await waitStorage('libraryRevision',4);
   assert.equal((await state()).mediaBytes,saved.mediaBytes);
   const result=await o.evaluate(async()=>Promise.all(Array.from({length:121},(_,i)=>chrome.runtime.sendMessage({action:'saveText',text:'新记录'+i}))));
   assert(result.every(r=>r.success));
   const many=await state();
   assert.equal(many.temporaryStorage.length,123);
   assert.deepEqual(many.temporaryStorage[0],legacy);
   assert.equal((await o.evaluate(()=>chrome.runtime.sendMessage({action:'replaceStorage',items:[],revision:1}))).error,'stale');
   const popup=await open(base+'popup.html');
   popup.on('dialog',d=>d.accept());
   await popup.click('#clearStorageBtn');
   await waitStorage('mediaBytes',0);
   assert.deepEqual((await state()).temporaryStorage,[]);
   for(const im of item.images)assert.equal((await o.evaluate(key=>chrome.runtime.sendMessage({action:'readMedia',key}),im.mediaId)).error,'missing');
   console.log('PASS hotkey, undo, concurrency, 123 articles, stale guard and popup cleanup');
 }finally{await ctx.close();server.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1});
