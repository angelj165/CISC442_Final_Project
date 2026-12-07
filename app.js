const PalmCV = (() => {
'use strict';
const PATTERNS=['1000','1100','1110','1111','0000','1010','1001','1101','0111'];
const CFG={straightAngle:155,bentAngle:125,straightRatio:.88,bentRatio:.72,holdMs:180,releaseMs:220,windowMs:100};
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const norm=a=>Math.hypot(...a);
const dist=(a,b)=>norm(sub(a,b));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
function angle(a,b,c){
  const u=sub(a,b),v=sub(c,b),den=norm(u)*norm(v);
  return den<1e-10?NaN:Math.acos(clamp(dot(u,v)/den,-1,1))*180/Math.PI;
}
function transform(H,p){return H.slice(0,2).map(row=>row[0]*p[0]+row[1]*p[1]+row[2]);}
function normalize(landmarks,width,height){
  if(!Array.isArray(landmarks)||landmarks.length!==21||!(width>0&&height>0)||
    !landmarks.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))return null;
  // First undo separate x/width and y/height scaling. Geometry needs equal units.
  const pixels=landmarks.map(p=>[p.x*width,p.y*height]);
  const wrist=pixels[0],v=sub(pixels[9],wrist),s=norm(v);
  if(s<1e-6||dist(pixels[5],pixels[17])/s<.12)return null;
  // eY follows wrist -> middle MCP; eX is perpendicular. H = S R T.
  // H is a similarity transform, NOT a fitted projective homography.
  const ex=[v[1]/s,-v[0]/s],ey=[v[0]/s,v[1]/s];
  const H=[[ex[0]/s,ex[1]/s,-dot(ex,wrist)/s],
           [ey[0]/s,ey[1]/s,-dot(ey,wrist)/s],[0,0,1]];
  return {points:pixels.map(p=>transform(H,p)),H,scale:s};
}
function features(points){
  return [5,9,13,17].map(m=>{
    const [a,b,c,d]=points.slice(m,m+4);
    const length=dist(a,b)+dist(b,c)+dist(c,d);
    return {pip:angle(a,b,c),dip:angle(b,c,d),ratio:length>1e-10?dist(a,d)/length:NaN};
  });
}
function classifyFeatures(fs,config=CFG){
  if(!fs||fs.some(f=>![f.pip,f.dip,f.ratio].every(Number.isFinite)))return {key:null,pattern:'????'};
  const states=fs.map(f=>f.pip>=config.straightAngle&&f.dip>=config.straightAngle&&f.ratio>=config.straightRatio?'1':
    f.pip<=config.bentAngle||f.dip<=config.bentAngle||f.ratio<=config.bentRatio?'0':'?');
  const pattern=states.join('');
  return {pattern,key:PATTERNS.includes(pattern)?pattern:null};
}
function geometry(landmarks,width,height){
  const normalized=normalize(landmarks,width,height);
  if(!normalized)return {key:null,pattern:'????',features:null,normalized:null};
  const fs=features(normalized.points);
  return {...classifyFeatures(fs),features:fs,normalized};
}
class FeatureMean {
  constructor(windowMs=CFG.windowMs){this.windowMs=windowMs;this.reset();}
  reset(){this.samples=[];}
  update(fs,t){
    if(!fs){this.reset();return null;}
    this.samples.push({t,fs});this.samples=this.samples.filter(s=>t-s.t<=this.windowMs);
    // A causal equal-weight mean over recent observations, not image convolution.
    return fs.map((_,i)=>Object.fromEntries(['pip','dip','ratio'].map(k=>[k,
      this.samples.reduce((sum,s)=>sum+s.fs[i][k],0)/this.samples.length])));
  }
}
class Gate {
  constructor(holdMs=CFG.holdMs,releaseMs=CFG.releaseMs){this.holdMs=holdMs;this.releaseMs=releaseMs;this.reset();}
  reset(){this.candidate=null;this.since=null;this.accepted=null;this.missingSince=null;}
  update(key,t){
    if(key===null){
      this.candidate=null;this.since=null;
      if(this.missingSince===null)this.missingSince=t;
      if(t-this.missingSince>=this.releaseMs){const stop=this.accepted!==null;this.accepted=null;return {trigger:null,stop};}
      return {trigger:null,stop:false};
    }
    this.missingSince=null;
    if(key!==this.candidate){this.candidate=key;this.since=t;}
    if(t-this.since>=this.holdMs&&key!==this.accepted){this.accepted=key;return {trigger:key,stop:false};}
    return {trigger:null,stop:false};
  }
}
const api={PATTERNS,CFG,angle,transform,normalize,features,classifyFeatures,geometry,FeatureMean,Gate};
return api;
})();

const video=document.getElementById('video');
const canvas=document.getElementById('canvas');
const ctx=canvas.getContext('2d');
const startButton=document.getElementById('startButton');
const cameraToggle=document.getElementById('cameraToggle');
const soundButton=document.getElementById('soundButton');
const statusEl=document.getElementById('cameraStatus');
const placeholder=document.getElementById('placeholder');
const badge=document.getElementById('detectedBadge');
const chordName=document.querySelector('.chord-name');
const chordOverline=document.querySelector('.chord-overline');
const chordDesc=document.querySelector('.chord-desc');
const rows=[...document.querySelectorAll('.map-row')];
const recordButton=document.getElementById('recordButton');
const recordStatus=document.getElementById('recordStatus');
const recordings=document.getElementById('recordings');

const chordMap={
  '1000':{name:'C',type:'major',desc:'C major',notes:[261.63,329.63,392,523.25]},
  '1100':{name:'G',type:'major',desc:'G major',notes:[196,246.94,293.66,392]},
  '1110':{name:'Am',type:'minor',desc:'A minor',notes:[220,261.63,329.63,440]},
  '1111':{name:'F',type:'major',desc:'F major',notes:[174.61,220,261.63,349.23]},
  '0000':{name:'Dm',type:'minor',desc:'D minor',notes:[146.83,174.61,220,293.66]},
  '1010':{name:'Em',type:'minor',desc:'E minor',notes:[164.81,196,246.94,329.63]},
  '1001':{name:'D',type:'major',desc:'D major',notes:[146.83,185,220,293.66]},
  '1101':{name:'A7',type:'dominant 7',desc:'A dominant 7',notes:[220,277.18,329.63,392]},
  '0111':{name:'E7',type:'dominant 7',desc:'E dominant 7',notes:[164.81,207.65,246.94,311.13]}
};
let cameraStream=null, hands=null, audioContext=null, lastPlayed=0;
let audioEnabled=false, masterGain=null, cameraTask=null, cameraGeneration=0;
const voices=new Set(), featureMean=new PalmCV.FeatureMean(), gate=new PalmCV.Gate();
let lastSeen=0;
function resetRecognition(){featureMean.reset();gate.reset();stopNotes();}
let mediaRecorder=null, recordingDestination=null, recordingChunks=[], recordingTimer=null, recordingStartedAt=0, recordingCount=0;
const cameraHint=document.getElementById('cameraHint');

async function setupAudio(){
  if(!audioContext){
    audioContext=new (window.AudioContext||window.webkitAudioContext)();
    masterGain=audioContext.createGain();masterGain.gain.value=.6;
    masterGain.connect(audioContext.destination);
    recordingDestination=audioContext.createMediaStreamDestination();
    masterGain.connect(recordingDestination);
  }
  if(audioContext.state==='suspended')await audioContext.resume();
}
function stopNotes(){
  for(const osc of voices){try{osc.stop()}catch(_){}}voices.clear();
  chordName.classList.remove('playing');chordOverline.textContent='READY';
}
function playChord(chord){
  if(!audioEnabled||!audioContext)return;
  stopNotes();const now=audioContext.currentTime;
  chord.notes.forEach((freq,i)=>{
    const osc=audioContext.createOscillator(),gain=audioContext.createGain();
    osc.type='sine';osc.frequency.value=freq;
    const onset=now+i*.012;
    gain.gain.setValueAtTime(0,onset);gain.gain.linearRampToValueAtTime(.13,onset+.045);
    gain.gain.exponentialRampToValueAtTime(.001,now+1.65);
    osc.connect(gain);gain.connect(masterGain);voices.add(osc);
    osc.onended=()=>{voices.delete(osc);osc.disconnect();gain.disconnect();
      if(!voices.size){chordName.classList.remove('playing');chordOverline.textContent='LAST CHORD';}};
    osc.start(onset);osc.stop(now+1.7);
  });
  chordName.classList.add('playing');chordOverline.textContent='NOW PLAYING';
}
function setRecordStatus(message,isError=false){recordStatus.textContent=message;recordStatus.classList.toggle('error',isError)}
function addRecording(blob,mimeType){
  recordingCount++;
  const url=URL.createObjectURL(blob);
  const extension=mimeType.includes('mp4')?'mp4':mimeType.includes('ogg')?'ogg':'webm';
  const item=document.createElement('div'); item.className='recording-item';
  const title=document.createElement('div'); title.className='recording-title'; title.textContent=`Recording ${recordingCount}`;
  const actions=document.createElement('div'); actions.className='recording-actions';
  const download=document.createElement('a'); download.href=url; download.download=`palm-player-take-${recordingCount}.${extension}`; download.textContent='DOWNLOAD';
  const remove=document.createElement('button'); remove.type='button'; remove.textContent='DELETE';
  const audio=document.createElement('audio'); audio.controls=true; audio.src=url; audio.preload='metadata';
  remove.addEventListener('click',()=>{audio.pause();URL.revokeObjectURL(url);item.remove();setRecordStatus('Recording deleted. Ready for another take.')});
  actions.append(download,remove); item.append(title,actions,audio); recordings.prepend(item);
  setRecordStatus('Recording saved in this page. Download it to keep a copy.');
}
function startRecording(){
  if(!window.MediaRecorder||!audioContext){setRecordStatus('Audio recording is not supported in this browser.',true);return}
  const formats=['audio/webm;codecs=opus','audio/mp4','audio/webm','audio/ogg;codecs=opus'];
  const mimeType=formats.find(type=>MediaRecorder.isTypeSupported(type));
  try{
    recordingChunks=[];
    mediaRecorder=mimeType?new MediaRecorder(recordingDestination.stream,{mimeType}):new MediaRecorder(recordingDestination.stream);
    mediaRecorder.ondataavailable=event=>{if(event.data?.size)recordingChunks.push(event.data)};
    mediaRecorder.onstop=()=>{
      const type=mediaRecorder.mimeType||mimeType||'audio/webm';
      const blob=new Blob(recordingChunks,{type});
      if(blob.size)addRecording(blob,type);else setRecordStatus('No chord audio captured. Start a take, then play a chord.',true);
      recordingChunks=[];recordButton.disabled=!audioEnabled;
    };
    mediaRecorder.start(250); recordingStartedAt=Date.now();
    recordButton.classList.add('recording');recordButton.innerHTML='Stop recording';
    setRecordStatus('REC 00:00 · Recording chords');
    recordingTimer=setInterval(()=>{const seconds=Math.floor((Date.now()-recordingStartedAt)/1000);setRecordStatus(`REC ${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')} · Recording chords`)},500);
  }catch(error){console.error(error);setRecordStatus('Could not start recording. Try another browser.',true)}
}
function stopRecording(){
  if(recordingTimer){clearInterval(recordingTimer);recordingTimer=null}
  if(mediaRecorder?.state==='recording'){recordButton.disabled=true;mediaRecorder.stop()}
  recordButton.classList.remove('recording');recordButton.innerHTML='Start recording';
  setRecordStatus('Finishing recording…');
}
function showChord(key){
  const chord=chordMap[key]; if(!chord)return;
  chordName.innerHTML=`${chord.name}`; chordName.classList.remove('playing'); void chordName.offsetWidth; chordName.classList.add('playing');
  chordOverline.textContent='CURRENT CHORD'; chordDesc.textContent=chord.desc;
  rows.forEach(r=>r.classList.toggle('active',r.dataset.gesture===key));
  playChord(chord); lastPlayed=performance.now();
}
const links=[[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
function drawHand(context,points){
  context.lineWidth=2;context.strokeStyle='#b9fa77';context.fillStyle='#ecffd7';
  for(const [a,b] of links){context.beginPath();context.moveTo(...points[a]);context.lineTo(...points[b]);context.stroke();}
  for(const q of points){context.beginPath();context.arc(...q,3,0,Math.PI*2);context.fill();}
}
function onResults(results){
  const t=performance.now();lastSeen=t;
  canvas.width=video.videoWidth;canvas.height=video.videoHeight;
  ctx.clearRect(0,0,canvas.width,canvas.height);
  const hand=results.multiHandLandmarks?.[0]||null;
  // 1. Correct x/y units and transform into hand-centered coordinates.
  // 2. Calculate PIP/DIP joint angles and dimensionless straightness ratios.
  // 3. Average recent features, classify the pose and apply a time-based gate.
  const measured=PalmCV.geometry(hand,canvas.width,canvas.height);
  const filtered=featureMean.update(measured.features,t);
  const pose=PalmCV.classifyFeatures(filtered);
  const event=gate.update(pose.key,t);
  if(event.stop)stopNotes();
  if(event.trigger&&audioEnabled)showChord(event.trigger);
  badge.style.display=hand?'flex':'none';
  rows.forEach(r=>r.classList.toggle('active',r.dataset.gesture===gate.accepted));
  cameraHint.textContent=!hand?'Show one hand with your palm toward the camera':pose.key?
    `${chordMap[pose.key].name} · Hold steady${audioEnabled?'':' · Enable sound to play'}`:
    'Pose not recognized. Adjust your fingers.';
  if(hand)drawHand(ctx,hand.map(v=>[v.x*canvas.width,v.y*canvas.height]));
}
// A stalled detector must not leave a chord active or stale state indefinitely.
setInterval(()=>{if(cameraStream&&performance.now()-lastSeen>700){resetRecognition();cameraHint.textContent='WAITING FOR CAMERA RESULTS';}},250);
async function startCamera(){
  if(cameraStream?.active||cameraTask)return;
  const generation=++cameraGeneration;
  startButton.disabled=true;startButton.textContent='Starting camera…';
  try{
    if(typeof Hands==='undefined')throw Error('MediaPipe did not load. Check internet access and reload.');
    cameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:1280},height:{ideal:720}},audio:false});
    video.srcObject=cameraStream;await video.play();
    hands=new Hands({locateFile:file=>`https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`});
    hands.setOptions({maxNumHands:1,modelComplexity:1,minDetectionConfidence:.62,minTrackingConfidence:.58});
    hands.onResults(r=>{if(generation===cameraGeneration)onResults(r)});
    placeholder.style.display='none';statusEl.textContent='CAMERA ON';statusEl.classList.add('on');
    cameraToggle.disabled=false;soundButton.disabled=false;startButton.textContent='Camera on';
    startButton.classList.add('running');lastSeen=performance.now();
    const model=hands;
    cameraTask=(async()=>{
      while(cameraStream?.active&&generation===cameraGeneration){
        if(video.readyState>=2)await model.send({image:video});
        await new Promise(requestAnimationFrame);
      }
    })();
    cameraTask.catch(async err=>{console.error(err);await stopCamera();document.getElementById('permissionNote').textContent='Tracking failed: '+err.message;});
  }catch(err){await stopCamera();statusEl.textContent='CAMERA UNAVAILABLE';document.getElementById('permissionNote').textContent=err.message+' Use localhost or HTTPS and allow camera access.';}
}
async function stopCamera(){
  ++cameraGeneration;
  if(mediaRecorder?.state==='recording')stopRecording();
  if(cameraStream)cameraStream.getTracks().forEach(track=>track.stop());cameraStream=null;
  const pending=cameraTask,model=hands;cameraTask=null;hands=null;
  video.pause();video.srcObject=null;ctx.clearRect(0,0,canvas.width,canvas.height);
  resetRecognition();placeholder.style.display='flex';badge.style.display='none';
  statusEl.textContent='CAMERA OFF';statusEl.classList.remove('on');cameraToggle.disabled=true;
  startButton.textContent='Stopping…';startButton.disabled=true;startButton.classList.remove('running');
  cameraHint.textContent='CAMERA OFF';
  if(pending)try{await pending}catch(_){}
  if(model)try{await model.close()}catch(_){}
  startButton.textContent='Start camera';startButton.disabled=false;
}
startButton.addEventListener('click',startCamera);
cameraToggle.addEventListener('click',stopCamera);
soundButton.addEventListener('click',async()=>{
  try{
    await setupAudio();audioEnabled=!audioEnabled;resetRecognition();
    soundButton.textContent=audioEnabled?'Mute sound':'Enable sound';
    recordButton.disabled=!audioEnabled;
    if(!audioEnabled&&mediaRecorder?.state==='recording')stopRecording();
    setRecordStatus(audioEnabled?'Ready to record generated audio.':'Sound muted.');
  }catch(err){setRecordStatus('Could not enable sound: '+err.message,true);}
});
recordButton.addEventListener('click',()=>mediaRecorder?.state==='recording'?stopRecording():startRecording());
document.getElementById('editButton').addEventListener('click',()=>{document.querySelector('.map-list').scrollIntoView({behavior:'smooth',block:'nearest'});document.querySelector('.map-list').classList.add('flash');setTimeout(()=>document.querySelector('.map-list').classList.remove('flash'),650)});

// Draw pose silhouettes in the guide using the same finger order: thumb, index, middle, ring, pinky.
rows.forEach(row=>{const pattern=row.dataset.gesture;row.querySelectorAll('.shape b').forEach((finger,i)=>{if(i>0&&pattern[i-1]==='1')finger.classList.add('up')})});