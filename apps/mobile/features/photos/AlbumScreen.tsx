import React,{useEffect,useRef,useState} from 'react';
import {Alert,AppState,Platform,Image,Modal,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import {File,Paths} from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {maxPhotoBytes,type MediaClient,type Photo} from '../../../../packages/media-client';
import {photoTimings,enablePhotoTimings} from '../../../../packages/media-client/timing';
import {useAlbum} from '../../../../packages/media-client/useAlbum';
import {DeleteConfirmation} from './confirmation';

if (__DEV__ && process.env.EXPO_PUBLIC_MEDIA_TIMING === '1') {
  enablePhotoTimings(Platform.OS === 'ios' ? 'ios' : 'android', 'unrecorded', String(Platform.Version));
}

// Native FileReader works with React Native network blobs without requiring
// browser object URLs or retaining protected thumbnails on disk.
function dataUrl(blob:Blob){return new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Cannot read photo.'));reader.readAsDataURL(blob);});}
function Preview({photo,client,group,onError}:{photo:Photo;client:MediaClient;group:string;onError:(e:unknown)=>void}){
  const [uri,setUri]=useState<string>();
  useEffect(()=>{const abort=new AbortController();void client.content(group,photo.id,'thumbnail',abort.signal).then(dataUrl).then(value=>{if(!abort.signal.aborted)setUri(value);}).catch(e=>{if(!abort.signal.aborted){photoTimings.fail(photo.id,'preview-failed');onError(e);}});return()=>abort.abort();},[client,group,photo.id,onError]);
  return uri?<Image source={{uri}} accessibilityLabel={photo.caption||'Shared photo'} style={styles.image} onLoad={()=>photoTimings.mark(photo.id,'previewVisible')} onError={()=>photoTimings.fail(photo.id,'preview-failed')}/>:<Text style={styles.placeholder}>Loading preview…</Text>;
}
export function AlbumScreen({client,group}:{client:MediaClient;group:string}){
  const [active,setActive]=useState(AppState.currentState==='active');
  const album=useAlbum(client,group,active);
  const alive=useRef(true),files=useRef(new Set<File>()),downloads=useRef(new AbortController()),confirmation=useRef(new DeleteConfirmation());
  const [sharing,setSharing]=useState(false);
  const [preview,setPreview]=useState<{id:string;uri:string;caption:string}>();
  useEffect(()=>{if(!active||album.error)setPreview(undefined);},[active,album.error]);
  useEffect(()=>{const subscription=AppState.addEventListener('change',state=>{const foreground=state==='active';setActive(foreground);if(!foreground)confirmation.current.cancel();});return()=>subscription.remove();},[]);
  useEffect(()=>{alive.current=true;downloads.current=new AbortController();confirmation.current.cancel();return()=>{alive.current=false;confirmation.current.cancel();downloads.current.abort();for(const file of files.current){void Promise.resolve(file.delete()).catch(()=>{});}files.current.clear();};},[group,client]);
  // Pause network reads on background, but retain a share-sheet file until
  // its explicit share finishes. Unmount/logout still removes all owned files.
  useEffect(()=>{if(active)downloads.current=new AbortController();else downloads.current.abort();},[active]);
  async function exportTimings() {
    if (sharing) return;
    setSharing(true);
    const file = new File(Paths.cache, `circleup-image-timings-${Date.now()}.json`);
    files.current.add(file);
    try {
      if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is unavailable on this device.');
      file.create();
      file.write(JSON.stringify(photoTimings.report(), null, 2));
      if (!alive.current) return;
      await Sharing.shareAsync(file.uri, {mimeType: 'application/json', dialogTitle: 'Export image timing evidence'});
    } catch (error) {
      if (alive.current) album.fail(error);
    } finally {
      files.current.delete(file);
      if (file.exists) file.delete();
      if (alive.current) setSharing(false);
    }
  }
  async function pick(){
    try{
      const result=await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],allowsMultipleSelection:false,quality:1,exif:false});
      if(result.canceled||!alive.current)return;const asset=result.assets[0];
      if(!asset||!asset.fileSize||asset.fileSize>maxPhotoBytes)throw new Error('Choose a photo up to 12 MiB.');
      if(!['image/jpeg','image/png','image/webp'].includes(asset.mimeType??''))throw new Error('Choose a JPEG, PNG or WebP photo.');
      const response=await fetch(asset.uri);const blob=await response.blob();
      if(!alive.current)return;
      // Normalize file-provider MIME to the picker result; the server still validates actual bytes.
      album.select(new Blob([blob],{type:asset.mimeType!}));
    }catch(e){if(alive.current)album.fail(e);}
  }
  async function viewPhoto(photo:Photo){const signal=downloads.current.signal;try{const blob=await client.content(group,photo.id,'download',signal);const uri=await dataUrl(blob);if(!signal.aborted)setPreview({id:photo.id,uri,caption:photo.caption||'Shared photo'});}catch(e){if(!signal.aborted)album.fail(e);}}
  function confirmDelete(photo:Photo){const ticket=confirmation.current.open(active&&AppState.currentState==='active');if(ticket===undefined)return;Alert.alert('Delete photo?','Delete this photo from the shared album? You can’t undo this.',[
    {text:'Cancel',style:'cancel',onPress:()=>confirmation.current.dismiss(ticket)},
    {text:'Delete photo',style:'destructive',onPress:()=>{if(!alive.current||!confirmation.current.accept(ticket,active&&AppState.currentState==='active'))return;if(preview?.id===photo.id)setPreview(undefined);downloads.current.abort();downloads.current=new AbortController();void album.remove(photo.id);}},
  ],{cancelable:true,onDismiss:()=>confirmation.current.dismiss(ticket)});}
  async function share(photo:Photo){
    if(sharing)return;setSharing(true);let file:File|undefined;const signal=downloads.current.signal;
    try{
      if(!await Sharing.isAvailableAsync())throw new Error('Sharing is unavailable on this device.');
      const blob=await client.content(group,photo.id,'download',signal);const url=await dataUrl(blob);
      if(signal.aborted)return;
      const encoded=url.slice(url.indexOf(',')+1),binary=atob(encoded);const bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));
      file=new File(Paths.cache,`circleup-${photo.id}-${Date.now()}.webp`);files.current.add(file);await file.create();await file.write(bytes);
      if(signal.aborted)return;
      await Sharing.shareAsync(file.uri,{mimeType:'image/webp',dialogTitle:'Save or share photo'});
    }catch(e){if(!signal.aborted)album.fail(e);}finally{if(file){files.current.delete(file);try{await file.delete();}catch{/* File may already be removed on logout/background. */}}if(alive.current)setSharing(false);}
  }
  return <View style={styles.stack}>
    {photoTimings.enabled && <Pressable accessibilityRole="button" disabled={sharing||!active} onPress={()=>void exportTimings()}><Text style={styles.link}>Export image timing evidence</Text></Pressable>}
    <Text style={styles.title}>Your shared album</Text><Text style={styles.muted}>Keep your favourite moments together.</Text><Text style={styles.muted}>Only the uploader or group owner can delete photos.</Text>
    <Pressable accessibilityRole="button" disabled={album.busy} onPress={()=>void pick()} style={styles.button}><Text style={styles.buttonText}>Choose photo</Text></Pressable>
    <Text style={styles.muted}>JPEG, PNG or WebP · up to 12 MiB</Text>
    {album.source&&<View style={styles.card}><Text>{(album.source.size/1_000_000).toFixed(1)} MB selected</Text>
      <TextInput accessibilityLabel="Photo caption" placeholder="Add a caption" value={album.caption} maxLength={200} editable={!album.busy} onChangeText={album.setCaption} style={styles.input}/>
      <Pressable accessibilityRole="button" disabled={album.busy} onPress={()=>void album.upload()} style={styles.button}><Text style={styles.buttonText}>{album.busy?`Uploading ${album.progress}%`:album.error?'Retry upload':'Upload photo'}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={album.busy} onPress={()=>album.select()}><Text style={styles.link}>Remove selection</Text></Pressable>
    </View>}
    {album.busy&&<Text accessibilityRole="progressbar" accessibilityValue={{min:0,max:100,now:album.progress}} accessibilityLiveRegion="polite">Uploading {album.progress}%</Text>}
    {album.error&&<Text accessibilityRole="alert" style={styles.error}>{album.error}</Text>}
    <Pressable accessibilityRole="button" disabled={album.loading} onPress={()=>void album.refresh()}><Text style={styles.link}>{album.loading?'Loading album…':'Refresh album'}</Text></Pressable>
    {!album.items.length&&!album.loading&&!album.error&&<Text style={styles.card}>No photos yet. Add your first shared moment.</Text>}
    {album.items.map(photo=><View key={photo.id} style={styles.card}>
      {photo.status==='ready'&&active?<Preview photo={photo} client={client} group={group} onError={album.fail}/>:<Text style={styles.placeholder}>{photo.status==='rejected'?'Photo could not be approved':photo.status==='ready'?'Preview paused':'Preparing your photo…'}</Text>}
      <Text>{photo.caption||'A shared moment'}</Text>
      {photo.status==='ready'&&<Pressable accessibilityRole="button" disabled={!active} onPress={()=>void viewPhoto(photo)}><Text style={styles.link}>View photo</Text></Pressable>}
      {photo.status==='ready'&&<Pressable accessibilityRole="button" disabled={sharing||!active} onPress={()=>void share(photo)}><Text style={styles.link}>{sharing?'Preparing…':'Save or share photo'}</Text></Pressable>}
      <Pressable accessibilityRole="button" disabled={!active||album.deleting} onPress={()=>confirmDelete(photo)}><Text style={styles.link}>{album.deleting?'Deleting…':'Delete photo'}</Text></Pressable>
    </View>)}
    <Modal visible={!!preview} animationType="fade" onRequestClose={()=>setPreview(undefined)}><View style={{flex:1,backgroundColor:'#F5EFE5',padding:24,paddingTop:60}}><Pressable accessibilityRole="button" onPress={()=>setPreview(undefined)}><Text style={styles.link}>Close preview</Text></Pressable>{preview&&<><Image source={{uri:preview.uri}} accessibilityLabel={preview.caption} style={{flex:1,resizeMode:'contain'}}/><Text>{preview.caption}</Text></>}</View></Modal>
    {album.next&&<Pressable accessibilityRole="button" disabled={album.loading} onPress={()=>void album.refresh(album.next)}><Text style={styles.link}>Load more photos</Text></Pressable>}
  </View>;
}
const styles=StyleSheet.create({stack:{gap:16},title:{fontSize:24,fontWeight:'700',color:'#181818'},muted:{color:'#756F66',lineHeight:22},button:{backgroundColor:'#181818',borderRadius:12,padding:16,alignItems:'center'},buttonText:{color:'white',fontWeight:'600'},link:{color:'#181818',fontWeight:'600',paddingVertical:10},card:{backgroundColor:'white',borderColor:'#D8C7AD',borderWidth:1,borderRadius:16,padding:18,gap:14},image:{width:'100%',height:220,borderRadius:10,resizeMode:'cover'},placeholder:{paddingVertical:42,textAlign:'center',color:'#756F66'},input:{borderWidth:1,borderColor:'#D8C7AD',borderRadius:9,padding:12},error:{color:'#9E352D',padding:12,backgroundColor:'#FFF1ED'}});
