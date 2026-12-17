// Shared accounting for legacy inline data and binary attachments.
(() => {
    const MiB=1024*1024;
    function limit(value){
        return ([10,50,100,200].includes(value)?value:100)*MiB;
    }
    async function measure(){
        const local=chrome.storage.local;
        const [bytes,{mediaBytes=0,storageLimit}]=await Promise.all([
            local.getBytesInUse(null),local.get(['mediaBytes','storageLimit'])
        ]);
        const used=bytes+mediaBytes,max=limit(storageLimit);
        return {used,limit:max,label:(used/MiB).toFixed(1)+' / '+max/MiB+' MB'};
    }
    const exists=im=>!!(im?.data || im?.mediaId);
    async function load(im){
        if(im.data||!im.mediaId)return im.data;
        const result=await chrome.runtime.sendMessage({action:'readMedia',key:im.mediaId});
        if(!result?.data)throw Error(globalThis.DocExportI18n.t('mediaUnavailable'));
        return result.data;
    }
    function display(img,im){
        if(!im.mediaId || im.data){img.src=im.data;return;}
        if(im.width>0&&im.height>0){
            img.width=Math.round(im.width);
            img.style.aspectRatio=im.width+' / '+im.height;
        }
        load(im).then(data=>{if(img.isConnected)img.src=data;}).catch(()=>{
            img.alt=globalThis.DocExportI18n.t('imageMissing');
        });
    }
    async function hydrate(item){
        if(!item.images?.some(im=>im.mediaId&&!im.data))return item;
        const images=[];
        for(const im of item.images)images.push(im.mediaId?{...im,data:await load(im)}:im);
        return {...item,images};
    }
    // Large illustrated articles can exceed a single runtime message. Keep the
    // text and metadata together and stream large image bodies in order.
    function post(port,message){
        const detach=im=>{
            if(!im.data||im.data.length<32768)return im;
            const id=next++;
            for(let at=0;at<im.data.length;at+=4*MiB)
                port.postMessage({piece:im.data.slice(at,at+4*MiB),id});
            return {...im,data:'',partId:id};
        };
        let next=0;
        const strip=item=>item?.images?{...item,images:item.images.map(detach)}:item;
        if(message.article)message={...message,article:strip(message.article)};
        if(message.items)message={...message,items:message.items.map(strip)};
        if(message.data?.images)message={...message,data:strip(message.data)};
        if(message.images)message=strip(message);
        port.postMessage(message);
    }
    function listen(port,done){
        const parts=new Map();
        function accept(msg){
            if(typeof msg.piece==='string'){
                parts.set(msg.id,(parts.get(msg.id)||'')+msg.piece);return;
            }
            port.onMessage.removeListener(accept);
            for(const item of [msg,msg.data,msg.article,...(msg.items||[])]){
                for(const im of item?.images||[]){
                    if(im.partId==null)continue;
                    im.data=parts.get(im.partId)||'';
                    delete im.partId;
                }
            }
            parts.clear();done(msg);
        }
        port.onMessage.addListener(accept);
    }
    function exchange(port,message){
        return new Promise(resolve=>{
            port.onDisconnect.addListener(()=>{
                const err=chrome.runtime.lastError;
                resolve({error:err?'noAccess':'failed'});
            });
            listen(port,result=>{resolve(result);port.disconnect();});
            try{post(port,message);}catch{port.disconnect();resolve({error:'tooLarge'});}
        });
    }
    function save(message,callback){
        const items=message.items||[message.data];
        const size=items.reduce((sum,it)=>sum+(it?.images||[]).reduce((n,im)=>n+(im.data?.length||0),0),0);
        const result=size>8*MiB?exchange(chrome.runtime.connect({name:'save-media'}),message)
            :chrome.runtime.sendMessage(message).catch(()=>({success:false,error:'failed'}));
        if(callback)result.then(callback);
        return result;
    }
    globalThis.DocMedia={post,listen,exchange,save,MiB,limit,measure,usage:async()=>(await measure()).label,exists,display,hydrate};
})();
