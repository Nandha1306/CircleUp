export interface ShareSession {id:string;endsAt:string}
export interface Position {latitude:number;longitude:number;timestamp:number}
export interface LocationBridge {
  available():Promise<boolean>;
  permission(background:boolean):Promise<boolean>;
  requestPermission(background:boolean):Promise<boolean>;
  start(background:boolean,onPoint:(point:Position)=>Promise<void>):Promise<void>;
  stop():Promise<void>;
}
export interface ShareApi {start(group:string,seconds:number):Promise<ShareSession>;point(group:string,share:string,point:Position):Promise<void>;stop(group:string,share:string):Promise<void>}

// Platform-independent safety boundary. No token, position or permission is
// persisted here. Native/runtime integration must supply trusted adapters.
export class SharingController {
  private generation=0;
  private session?:{group:string;share:ShareSession;background:boolean};
  private expiry?:ReturnType<typeof setTimeout>;
  private busy=false;
  state:'stopped'|'starting'|'sharing'|'stop-pending'='stopped';
  constructor(private bridge:LocationBridge,private api:ShareApi,private verifiedGateway:boolean,private now=()=>Date.now()){}
  async start(group:string,seconds:number,background:boolean,consent:boolean){
    if(!this.verifiedGateway)throw new Error('Verified Location integration is not available yet.');
    if(!consent||!Number.isInteger(seconds)||seconds<60||seconds>28800||!/^[a-f0-9-]{36}$/i.test(group))throw new Error('Confirm a group and sharing duration.');
    if(this.busy||this.session)throw new Error('Stop the current share first.');
    this.busy=true;this.state='starting';const version=++this.generation;
    let created:ShareSession|undefined;
    try{
      if(!await this.bridge.available()||!await this.bridge.requestPermission(background))throw new Error('Location permission is required.');
      if(version!==this.generation)return;
      // Server admission precedes any collection: demo/expired credentials must
      // never cause even a first real device position to be acquired.
      created=await this.api.start(group,seconds);
      const end=Date.parse(created.endsAt);
      if(!/^[a-f0-9-]{36}$/i.test(created.id)||!Number.isFinite(end)||end<=this.now()||end>this.now()+seconds*1000+5000)throw new Error('Invalid share response.');
      if(version!==this.generation){await this.api.stop(group,created.id);return;}
      this.session={group,share:created,background};
      await this.bridge.start(background,async point=>{
        if(version!==this.generation||!this.session)return;
        // Check withdrawal before every emission, not only at initial consent.
        if(this.now()>=end||!await this.bridge.permission(background)){await this.stop();return;}
        if(version!==this.generation||!this.session)return;
        if(!Number.isFinite(point.latitude)||!Number.isFinite(point.longitude)||Math.abs(point.latitude)>90||Math.abs(point.longitude)>180||!Number.isFinite(point.timestamp)||Math.abs(this.now()-point.timestamp)>60000)return;
        try{await this.api.point(group,created!.id,point);}catch{await this.stop();}
      });
      if(version!==this.generation){await this.bridge.stop();return;}
      this.state='sharing';this.expiry=setTimeout(()=>{void this.stop();},Math.max(0,end-this.now()));
    }catch(error){
      if(version===this.generation){await this.stop();}
      throw error;
    }finally{this.busy=false;}
  }
  async checkPermission(){if(this.session&&!await this.bridge.permission(this.session.background))await this.stop();}
  async backgrounded(){if(this.session&&!this.session.background)await this.stop();}
  async stop(){
    ++this.generation;clearTimeout(this.expiry);
    // Stop native collection first, even if the network is offline. Keep only
    // the share reference in memory when server cancellation must be retried.
    try{await this.bridge.stop();}finally{
      const current=this.session;
      if(current){try{await this.api.stop(current.group,current.share.id);this.session=undefined;}catch{this.state='stop-pending';return;}}
      this.state='stopped';
    }
  }
}
