import { photoTimings, type PhotoTimings } from './timing';
import { createWebClient } from '../realtime-client/web';
import { createNativeClient } from '../realtime-client/native';
import type { PlatformOptions } from '../realtime-client/transport';
import { ConditionalSnapshots } from '../realtime-client/snapshots';
// Shared web/native transport. Session credentials stay in memory and are sent
// only to constructed paths on the configured gateway, never server-returned URLs.
export interface Photo {id:string;status:'reserved'|'submitted'|'ready'|'rejected';caption?:string}
export interface PhotoPage {items:Photo[];nextCursor?:string}
export interface UploadAttempt {reservationKey:string;completionKey:string;grant?:{photoId:string;uploadToken:string};uploaded?:boolean;source?:Blob;group?:string;caption?:string}
export class MediaClientError extends Error {constructor(readonly status:number,readonly code:string,message:string){super(message);}}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const maxPhotoBytes=12*1024*1024;
export const newAttempt=():UploadAttempt=>{
  const key=()=>globalThis.crypto?.randomUUID?.()??`photo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return {reservationKey:key(),completionKey:key()};
};
function error(status:number){return new MediaClientError(status,'MEDIA_REQUEST_FAILED',status===401?'Your session expired. Sign in again.':status===403||status===404?'This album or photo is unavailable, or you do not have permission to change it.':status===413?'This photo exceeds the upload limit.':status===415?'Choose a JPEG, PNG or WebP image.':status===409?'The upload changed or expired. Choose the photo again.':'Cannot finish this request. Check your connection and retry.');}
function photo(value:unknown):Photo{
  const v=value as Photo;
  if(!v||!uuid.test(v.id)||!['reserved','submitted','ready','rejected'].includes(v.status)||(v.caption!==undefined&&typeof v.caption!=='string'))throw error(503);
  return {id:v.id,status:v.status,...(v.caption?{caption:v.caption}:{})};
}
export function createMediaClient(
  baseUrl:string,
  authorize:()=>Promise<string>,
  transport:typeof fetch=fetch,
  timings:PhotoTimings=photoTimings,
  live?: { platform: 'web' | 'mobile'; origin: string; socketUrl: string },
){
  const root=baseUrl.replace(/\/$/,'');
  const snapshots = new ConditionalSnapshots();
  const groupPath=(group:string)=>{if(!uuid.test(group))throw error(400);return `/groups/${group}/photos`;};
  const photoPath=(group:string,id:string)=>{if(!uuid.test(id))throw error(400);return `${groupPath(group)}/${id}`;};
  async function call(path:string,method='GET',body?:unknown,key?:string,signal?:AbortSignal){
    const token=await authorize();if(signal?.aborted)throw error(0);const abort=new AbortController();const timer=setTimeout(()=>abort.abort(),15000);
    const cancel=()=>abort.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)abort.abort();
    try{
      if (method === 'GET') {
        return await snapshots.json(root + path, {
          method, signal: abort.signal, credentials: 'omit', redirect: 'error',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        }, transport);
      }
      const response=await transport(root+path,{method,signal:abort.signal,credentials:'omit',cache:'no-store',redirect:'error',headers:{Authorization:`Bearer ${token}`,Accept:'application/json',...(body!==undefined?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
      if(!response.ok)throw error(response.status);
      if(method==='DELETE')return undefined;
      return await response.json();
    }catch(e){if(e instanceof MediaClientError)throw e;throw error((e as {status?:number}|null)?.status ?? 0);}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
  }
  function observe(group:string,item:Photo){
    if(item.status==='rejected')timings.fail(item.id,'rejected');
    if(item.status==='ready'){
      timings.mark(item.id,'processedReady');
      if(timings.claimProbe(item.id)){
        void api.content(group,item.id,'download',timings.signal(item.id))
          .catch(()=>timings.fail(item.id,'download-failed'));
      }
    }
    return item;
  }
  const api = {
    watch(group: string, callbacks: Pick<PlatformOptions, 'snapshot' | 'apply' | 'clear'>) {
      if (!live) return;
      const make = live.platform === 'web' ? createWebClient : createNativeClient;
      const feed = make({
        ...callbacks,
        actorKey: newAttempt().reservationKey,
        apiOrigin: live.origin,
        socketUrl: live.socketUrl,
        token: authorize,
        fetch: transport,
      });
      feed.subscribe(group);
      feed.connect();
      return () => feed.close();
    },
    async list(group:string,cursor?:string,signal?:AbortSignal):Promise<PhotoPage>{
      const value=await call(groupPath(group)+'?limit=25'+(cursor?'&cursor='+encodeURIComponent(cursor):''),'GET',undefined,undefined,signal);
      if(!value||!Array.isArray(value.items)||value.items.length>100||(value.nextCursor!==undefined&&typeof value.nextCursor!=='string'))throw error(503);
      return {items:value.items.map((item:unknown)=>observe(group,photo(item))),...(value.nextCursor?{nextCursor:value.nextCursor}:{})};
    },
    async get(group:string,id:string,signal?:AbortSignal){return observe(group,photo(await call(photoPath(group,id),'GET',undefined,undefined,signal)));},
    async remove(group:string,id:string,key:string,signal?:AbortSignal){
      if(!uuid.test(group)||!uuid.test(id))throw error(400);
      if(typeof key!=='string'||key.length<16||key.length>512)throw error(400);
      snapshots.clear();
      try{await call(photoPath(group,id),'DELETE',undefined,key,signal);}
      finally{snapshots.clear();}
    },
    async content(group:string,id:string,variant:'thumbnail'|'download',signal?:AbortSignal){
      const token=await authorize();const abort=new AbortController();const cancel=()=>abort.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)abort.abort();const timer=setTimeout(cancel,15000);
      try{
        const response=await transport(root+photoPath(group,id)+'/content?variant='+variant,{headers:{Authorization:`Bearer ${token}`},credentials:'omit',cache:'no-store',redirect:'error',signal:abort.signal});
        if(!response.ok)throw error(response.status);
        if(response.headers.get('content-type')?.split(';')[0]!=='image/webp')throw error(503);
        const blob=await response.blob();
        if(blob.size>maxPhotoBytes)throw error(503);
        timings.mark(id,variant==='thumbnail'?'thumbnailReceived':'fullFileReceived');
        return blob;
      }catch(e){if(e instanceof MediaClientError)throw e;throw error(0);}finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
    },
    async upload(group:string,blob:Blob,caption:string,attempt:UploadAttempt,progress:(value:number)=>void,signal?:AbortSignal){
      if(!['image/jpeg','image/png','image/webp'].includes(blob.type)||!blob.size||blob.size>maxPhotoBytes)throw error(blob.size>maxPhotoBytes?413:415);
      if(attempt.source&&(attempt.source!==blob||attempt.group!==group||attempt.caption!==caption))throw error(409);
      attempt.source=blob;attempt.group=group;attempt.caption=caption;
      if(caption.length>200)throw new MediaClientError(400,'INVALID_CAPTION','Use a caption of up to 200 characters.');
      timings.begin(attempt,blob.size,signal);
      try {
        if(!attempt.grant){
          const grant=await call(groupPath(group),'POST',{bytes:blob.size,contentType:blob.type,...(caption?{caption}:{})},attempt.reservationKey,signal);
          if(!grant||!uuid.test(grant.photoId)||typeof grant.uploadToken!=='string'||grant.uploadToken.length<16||grant.uploadUrl!==`/v1${photoPath(group,grant.photoId)}/upload`)throw error(503);
          attempt.grant={photoId:grant.photoId,uploadToken:grant.uploadToken};
        }
        timings.bind(attempt,attempt.grant.photoId);
        if(!attempt.uploaded){
          const token=await authorize();
          await new Promise<void>((resolve,reject)=>{
            const xhr=new XMLHttpRequest();const cancel=()=>xhr.abort();
            xhr.open('PUT',root+photoPath(group,attempt.grant!.photoId)+'/upload');xhr.timeout=60000;
            xhr.setRequestHeader('Authorization',`Bearer ${token}`);xhr.setRequestHeader('Upload-Token',attempt.grant!.uploadToken);xhr.setRequestHeader('Content-Type',blob.type);
            xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.min(99,Math.round(e.loaded/e.total*100)));};
            const cleanup=()=>signal?.removeEventListener('abort',cancel);
            xhr.onload=()=>{cleanup();if(xhr.status===204){attempt.uploaded=true;timings.mark(attempt.grant!.photoId,'uploadAccepted');resolve();}else reject(error(xhr.status));};
            xhr.onerror=xhr.ontimeout=xhr.onabort=()=>{cleanup();reject(error(0));};
            signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted){cleanup();reject(error(0));return;}
            xhr.send(blob);
          });
        }
        const result=photo(await call(photoPath(group,attempt.grant.photoId)+'/complete','POST',undefined,attempt.completionKey,signal));
        timings.mark(result.id,'completionAccepted');
        progress(100);
        return result;
      }catch(failure){
        timings.failAttempt(attempt);
        throw failure;
      }
    },
  };
  return api;
}
export type MediaClient=ReturnType<typeof createMediaClient>;
