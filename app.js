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
  '1000':{name:'C',type:'major',desc:'C major · bright and open',notes:[261.63,329.63,392,523.25]},
  '1100':{name:'G',type:'major',desc:'G major · warm and familiar',notes:[196,246.94,293.66,392]},
  '1110':{name:'Am',type:'minor',desc:'A minor · soft and reflective',notes:[220,261.63,329.63,440]},
  '1111':{name:'F',type:'major',desc:'F major · full and sunny',notes:[174.61,220,261.63,349.23]},
  '0000':{name:'Dm',type:'minor',desc:'D minor · gentle and moody',notes:[146.83,174.61,220,293.66]},
  '1010':{name:'Em',type:'minor',desc:'E minor · calm and spacious',notes:[164.81,196,246.94,329.63]},
  '1001':{name:'D',type:'major',desc:'D major · clear and bright',notes:[146.83,185,220,293.66]},
  '1101':{name:'A7',type:'dominant 7',desc:'A dominant 7 · bluesy and unresolved',notes:[220,277.18,329.63,392]},
  '0111':{name:'E7',type:'dominant 7',desc:'E dominant 7 · bluesy and warm',notes:[164.81,207.65,246.94,311.13]}
};
let cameraStream=null, hands=null, audioContext=null, lastGesture=null, stableGesture=null, stableFrames=0, lastPlayed=0;
let mediaRecorder=null, recordingDestination=null, recordingChunks=[], recordingTimer=null, recordingStartedAt=0, recordingCount=0;
const cameraHint=document.getElementById('cameraHint');

function setupAudio(){
  if(!audioContext) audioContext=new (window.AudioContext||window.webkitAudioContext)();
  if(audioContext.state==='suspended') audioContext.resume();
}
function playChord(chord){
  setupAudio(); const now=audioContext.currentTime;
  chord.notes.forEach((freq,i)=>{
    const osc=audioContext.createOscillator(), gain=audioContext.createGain();
    osc.type='sine'; osc.frequency.value=freq;
    gain.gain.setValueAtTime(0,now); gain.gain.linearRampToValueAtTime(.13,now+.045);
    gain.gain.exponentialRampToValueAtTime(.001,now+1.65);
    osc.connect(gain); gain.connect(audioContext.destination);
    if(recordingDestination&&mediaRecorder?.state==='recording')gain.connect(recordingDestination);
    osc.start(now+i*.012); osc.stop(now+1.7);
  });
}
function setRecordStatus(message,isError=false){recordStatus.textContent=message;recordStatus.classList.toggle('error',isError)}
function addRecording(blob,mimeType){
  recordingCount++;
  const url=URL.createObjectURL(blob);
  const extension=mimeType.includes('mp4')?'mp4':mimeType.includes('ogg')?'ogg':'webm';
  const item=document.createElement('div'); item.className='recording-item';
  const title=document.createElement('div'); title.className='recording-title'; title.textContent=`TAKE ${String(recordingCount).padStart(2,'0')} · CHORD SESSION`;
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
    recordingDestination=audioContext.createMediaStreamDestination(); recordingChunks=[];
    mediaRecorder=mimeType?new MediaRecorder(recordingDestination.stream,{mimeType}):new MediaRecorder(recordingDestination.stream);
    mediaRecorder.ondataavailable=event=>{if(event.data?.size)recordingChunks.push(event.data)};
    mediaRecorder.onstop=()=>{
      const type=mediaRecorder.mimeType||mimeType||'audio/webm';
      const blob=new Blob(recordingChunks,{type});
      if(blob.size)addRecording(blob,type);else setRecordStatus('No chord audio captured. Start a take, then play a chord.',true);
      recordingDestination=null;recordingChunks=[];recordButton.disabled=false;
    };
    mediaRecorder.start(250); recordingStartedAt=Date.now();
    recordButton.classList.add('recording');recordButton.innerHTML='<span class="record-dot">●</span> Stop recording';
    setRecordStatus('REC 00:00 · Play hand gestures to capture chords.');
    recordingTimer=setInterval(()=>{const seconds=Math.floor((Date.now()-recordingStartedAt)/1000);setRecordStatus(`REC ${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')} · Play hand gestures to capture chords.`)},500);
  }catch(error){console.error(error);recordingDestination=null;setRecordStatus('Could not start recording. Try another browser.',true)}
}
function stopRecording(){
  if(recordingTimer){clearInterval(recordingTimer);recordingTimer=null}
  if(mediaRecorder?.state==='recording'){recordButton.disabled=true;mediaRecorder.stop()}
  recordButton.classList.remove('recording');recordButton.innerHTML='<span class="record-dot">●</span> Start recording';
  setRecordStatus('Finishing recording…');
}
function showChord(key){
  const chord=chordMap[key]; if(!chord)return;
  chordName.innerHTML=`${chord.name}<span></span>`; chordName.classList.remove('playing'); void chordName.offsetWidth; chordName.classList.add('playing');
  chordOverline.textContent='NOW PLAYING'; chordDesc.textContent=chord.desc;
  rows.forEach(r=>r.classList.toggle('active',r.dataset.gesture===key));
  playChord(chord); lastPlayed=performance.now();
}
function classify(landmarks){
  // Count raised fingers from index through pinky. Thumb is ignored so poses work either handedness.
  const ids=[8,12,16,20], pips=[6,10,14,18];
  const up=ids.map((id,i)=>landmarks[id].y<landmarks[pips[i]].y-.01);
  const count=up.filter(Boolean).length;
  const pattern=up.map(finger=>finger?'1':'0').join('');
  // Keep a chord available for every finger count, with extra chords for distinct patterns.
  const fallback={0:'0000',1:'1000',2:'1100',3:'1110',4:'1111'};
  const key=chordMap[pattern]?pattern:fallback[count];
  return {key,count,pattern};
}
function onResults(results){
  canvas.width=video.videoWidth; canvas.height=video.videoHeight; ctx.clearRect(0,0,canvas.width,canvas.height);
  const found=results.multiHandLandmarks?.[0];
  if(!found){badge.style.display='none';stableGesture=null;stableFrames=0;cameraHint.textContent='SHOW YOUR HAND · PALM FACING THE CAMERA';return;}
  badge.style.display='flex';
  const hand=found;
  // Clean, understated landmark overlay.
  ctx.lineWidth=3;ctx.lineCap='round';ctx.strokeStyle='#b9fa77';ctx.fillStyle='#ecffd7';
  const links=[[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
  links.forEach(([a,b])=>{ctx.beginPath();ctx.moveTo(hand[a].x*canvas.width,hand[a].y*canvas.height);ctx.lineTo(hand[b].x*canvas.width,hand[b].y*canvas.height);ctx.stroke()});
  hand.forEach((p,i)=>{ctx.beginPath();ctx.arc(p.x*canvas.width,p.y*canvas.height,i===8||i===12||i===16||i===20?5:3,0,Math.PI*2);ctx.fill()});
  const pose=classify(hand), gesture=pose.key;
  const chord=chordMap[gesture];
  rows.forEach(r=>r.classList.toggle('active',r.dataset.gesture===gesture));
  cameraHint.textContent=`${pose.count} FINGER${pose.count===1?'':'S'} UP · ${chord.name} ${chord.type.toUpperCase()} · HOLD STEADY`;
  if(gesture===stableGesture)stableFrames++;else{stableGesture=gesture;stableFrames=1;}
  if(stableFrames>=5&&gesture!==lastGesture&&performance.now()-lastPlayed>500){lastGesture=gesture;showChord(gesture);cameraHint.textContent=`PLAYING ${chord.name} ${chord.type.toUpperCase()} · CHANGE FINGER COUNT FOR NEXT CHORD`;}
}
async function startCamera(){
  if(cameraStream?.active)return;
  startButton.disabled=true; startButton.textContent='Starting camera…';
  try{
    cameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:1280},height:{ideal:720}},audio:false});
    video.srcObject=cameraStream; await video.play();
    placeholder.style.display='none'; statusEl.textContent='CAMERA ON';statusEl.classList.add('on');
    cameraToggle.disabled=false;cameraToggle.textContent='Turn camera off';startButton.disabled=false;startButton.textContent='Camera on';
    soundButton.disabled=false;startButton.textContent='Camera on';startButton.classList.add('running');
    hands=new Hands({locateFile:file=>`https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`});
    hands.setOptions({maxNumHands:1,modelComplexity:1,minDetectionConfidence:.62,minTrackingConfidence:.58});
    hands.onResults(onResults);
    const loop=async()=>{if(video.readyState>=2){await hands.send({image:video})}if(cameraStream?.active)requestAnimationFrame(loop)};loop();
  }catch(err){console.error(err);startButton.disabled=false;startButton.textContent='Try camera again';statusEl.textContent='CAMERA UNAVAILABLE';document.getElementById('permissionNote').textContent='Allow camera access in your browser, then try again. Use localhost or HTTPS.';}
}
function stopCamera(){
  if(cameraStream)cameraStream.getTracks().forEach(track=>track.stop());
  cameraStream=null;
  if(hands){hands.close();hands=null;}
  video.pause();video.srcObject=null;ctx.clearRect(0,0,canvas.width,canvas.height);
  placeholder.style.display='flex';badge.style.display='none';
  statusEl.textContent='CAMERA OFF';statusEl.classList.remove('on');
  cameraToggle.disabled=true;cameraToggle.textContent='Turn camera off';
  startButton.disabled=false;startButton.textContent='Start camera';startButton.classList.remove('running');
  stableGesture=null;stableFrames=0;lastGesture=null;
  cameraHint.textContent='CAMERA OFF · TURN IT ON WHEN YOU WANT TO PLAY';
}
startButton.addEventListener('click',startCamera);
cameraToggle.addEventListener('click',stopCamera);
soundButton.addEventListener('click',()=>{setupAudio();recordButton.disabled=false;setRecordStatus('Ready. Start recording, then play your hand gestures.');playChord(chordMap['1000']);chordName.innerHTML='C<span></span>';chordName.classList.add('playing');chordOverline.textContent='SOUND CHECK';chordDesc.textContent='C major · bright and open'});
recordButton.addEventListener('click',()=>mediaRecorder?.state==='recording'?stopRecording():startRecording());
document.getElementById('editButton').addEventListener('click',()=>{document.querySelector('.map-list').scrollIntoView({behavior:'smooth',block:'nearest'});document.querySelector('.map-list').classList.add('flash');setTimeout(()=>document.querySelector('.map-list').classList.remove('flash'),650)});

// Draw pose silhouettes in the guide using the same finger order: thumb, index, middle, ring, pinky.
rows.forEach(row=>{const pattern=row.dataset.gesture;row.querySelectorAll('.shape b').forEach((finger,i)=>{if(i>0&&pattern[i-1]==='1')finger.classList.add('up')})});
