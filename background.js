importScripts('js/media.js', 'js/media-store.js');

function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function fetchImageAsBase64(url, referer) {
    const headers = {};
    if (referer) {
        headers.Referer = referer;
    }
    return fetch(url, { headers }).then(async function (response) {
        if (!response.ok) {
            throw new Error('HTTP ' + response.status);
        }
        const buffer = await response.arrayBuffer();
        const mimeType = (response.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
        return {
            base64: arrayBufferToBase64(buffer),
            mimeType: mimeType
        };
    });
}

// New saves and list mutations share one queue, so concurrent tabs cannot
// overwrite an append or remove an attachment that another tab just saved.
let writes = Promise.resolve();
function write(message) {
    const job = writes.then(() => changeStorage(message));
    writes = job.catch(() => {});
    return job;
}

async function changeStorage(message) {
    const local = chrome.storage.local;
    const {temporaryStorage: prior = [], libraryRevision = 0, storageLimit} =
        await local.get(['temporaryStorage', 'libraryRevision', 'storageLimit']);
    const before = MediaStore.keys(prior);
    await MediaStore.sweep(prior).catch(MediaStore.retrySweep);
    let items, attachments = [];
    if (message.action === 'saveText') {
        const source = message.data || {text:message.text};
        if (!source.text?.trim()) return {success:false,error:'empty'};
        const item = {
            text:source.text, images:source.images || [], tables:source.tables || [],
            timestamp:source.timestamp || Date.now()
        };
        if (source.links?.length) item.links = source.links;
        attachments = MediaStore.split(item);
        const used = await local.getBytesInUse(null) + MediaStore.bytes(prior);
        const size = new TextEncoder().encode(JSON.stringify(item)).length + MediaStore.bytes([item]);
        if (used + size + 128 > DocMedia.limit(storageLimit)) return {success:false,error:'quota'};
        items = [...prior, item];
    } else {
        if (message.revision !== libraryRevision) return {success:false,error:'stale'};
        items = message.items;
        if (!Array.isArray(items) || items.length > prior.length ||
            [...MediaStore.keys(items)].some(id => !before.has(id))) return {success:false,error:'invalid'};
    }
    const live = MediaStore.keys(items);
    await MediaStore.put(attachments);
    try {
        await local.set({
            temporaryStorage:items, libraryRevision:libraryRevision+1,
            mediaBytes:MediaStore.bytes(items)
        });
    } catch (error) {
        await MediaStore.remove(attachments.map(([key]) => key)).catch(MediaStore.retrySweep);
        throw error;
    }
    await MediaStore.remove([...before].filter(id => !live.has(id))).catch(MediaStore.retrySweep);
    return {success:true};
}

function storageError(err) {
    return {success:false, error:err.name === 'QuotaExceededError' ? 'quota' : err.message};
}

chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'save-media' || port.sender?.id !== chrome.runtime.id) return;
    DocMedia.listen(port, message => {
        if (!['saveText','replaceStorage'].includes(message.action)) return port.disconnect();
        write(message).catch(storageError).then(result => port.postMessage(result)).catch(() => {});
    });
});

// 监听来自content script的消息
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'openOptions') {
        chrome.runtime.openOptionsPage();
    } else if (message.action === 'openPopup') {
        // 在 Manifest V3 中使用 chrome.windows.create 创建弹出窗口
        chrome.windows.create({
            url: chrome.runtime.getURL('popup.html'),
            type: 'popup',
            width: 400,
            height: 600
        });
    } else if (message.action === 'exportDocument') {
        // 导出文档的消息
        const response = exportDocument();
        sendResponse(response || {success: true});
        return true; // 保持消息通道开放以便异步响应
    } else if (message.action === 'saveText' || message.action === 'replaceStorage') {
        write(message).catch(storageError).then(sendResponse);
        return true;
    } else if (message.action === 'readMedia') {
        MediaStore.read(message.key).catch(storageError).then(sendResponse);
        return true;
    } else if (message.action === 'fetchImage') {
        fetchImageAsBase64(message.url, message.referer)
            .then(function (result) {
                sendResponse({ success: true, base64: result.base64, mimeType: result.mimeType });
            })
            .catch(function (err) {
                sendResponse({ success: false, error: err.message || String(err) });
            });
        return true;
    } else if (message.action === 'updateArticleList') {
        // 处理文章列表更新消息
        if (message.data && message.data.removed) {
            // 通知所有标签页更新文章列表
            chrome.tabs.query({}, function(tabs) {
                tabs.forEach(tab => {
                    chrome.tabs.sendMessage(tab.id, {
                        action: 'refreshArticleList'
                    }).catch(() => {
                        // 忽略无法发送消息的标签页
                    });
                });
            });
        }
        sendResponse({ success: true });
        return true;
    }
});

// 导出文档的函数
function exportDocument() {
    // 获取当前活动标签页
    chrome.tabs.query({active: true, currentWindow: true}, function(tabs) {
        if (tabs.length === 0) {
            return;
        }
        
        const activeTab = tabs[0];
        
        // 获取暂存内容和相关设置
        chrome.storage.local.get(['temporaryStorage'], function(result) {
            if (chrome.runtime.lastError) {
                return;
            }
            const temporaryStorage = result.temporaryStorage || [];
            
            if (temporaryStorage.length === 0) {
                // 向内容脚本发送通知消息
                chrome.tabs.sendMessage(activeTab.id, {
                    action: 'showNotification',
                    i18nKey: 'noContentToExport'
                });
                return;
            }
            
            // 返回成功响应，通知内容脚本开始导出过程
            chrome.tabs.sendMessage(activeTab.id, {
                action: 'showNotification',
                i18nKey: 'exporting'
            });
        });
        
        // 返回成功响应
        return {success: true};
    });
}
