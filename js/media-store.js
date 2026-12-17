// Only the extension worker writes this database. Page content scripts never
// open a database in the website's origin. Metadata is published after bytes.
const MediaStore=(()=>{
    let connection;
    function open(){
        if(!connection)connection=new Promise((resolve,reject)=>{
            const req=indexedDB.open('web-to-doc-media',1);
            req.onupgradeneeded=()=>req.result.createObjectStore('images');
            req.onerror=()=>reject(req.error);
            req.onsuccess=()=>{
                const db=req.result;
                db.onversionchange=()=>{db.close();connection=null;};
                db.onclose=()=>{connection=null;};
                resolve(db);
            };
        }).catch(err=>{connection=null;throw err;});
        return connection;
    }
    async function transaction(mode,fn){
        const db=await open();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction('images',mode);
            tx.onabort=()=>reject(tx.error||Error('media write'));
            const req=fn(tx.objectStore('images'));
            tx.oncomplete=()=>resolve(req?.result);
        });
    }
    async function read(key){
        const entry=await transaction('readonly',store=>store.get(key));
        if(!entry)return {error:'missing'};
        const data=new Uint8Array(entry.buffer);
        const parts=[];
        for(let i=0;i<data.length;i+=32768)parts.push(String.fromCharCode(...data.subarray(i,i+32768)));
        return {data:entry.header+btoa(parts.join(''))};
    }
    function split(item){
        const entries=[];
        item.images=item.images.map(im=>{
            if(!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(im.data))return im;
            const comma=im.data.indexOf(',')+1;
            const raw=atob(im.data.slice(comma));
            const bytes=new Uint8Array(raw.length);
            for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
            const mediaId=crypto.randomUUID();
            entries.push([mediaId,{header:im.data.slice(0,comma),buffer:bytes.buffer}]);
            return {...im,data:'',mediaId,bytes:bytes.byteLength};
        });
        return entries;
    }
    const keys=items=>new Set(items.flatMap(item=>(item.images||[]).map(im=>im.mediaId).filter(Boolean)));
    const bytes=items=>items.reduce((n,item)=>n+(item.images||[]).reduce((s,im)=>s+(im.mediaId?im.bytes:0),0),0);
    async function put(entries){
        if(entries.length)await transaction('readwrite',store=>{for(const [k,v] of entries)store.put(v,k);});
    }
    async function remove(ids){
        if(ids.length)await transaction('readwrite',store=>{for(const k of ids)store.delete(k);});
    }
    // Also collect orphans left by a browser exit between the two commits.
    let swept=false;
    async function sweep(items){
        if(swept||typeof indexedDB==='undefined')return;
        const keysOnDisk=await transaction('readonly',s=>s.getAllKeys());
        const live=keys(items);
        await remove(keysOnDisk.filter(id=>!live.has(id)));
        swept=true;
    }
    function retrySweep(){swept=false;}
    return {read,split,keys,bytes,put,remove,sweep,retrySweep};
})();
