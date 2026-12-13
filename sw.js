const C="jadual-v5";
const A=["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(A)));self.skipWaiting()});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C&&x!=="cfg").map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=="GET"||u.origin!==location.origin||u.pathname.startsWith("/api/"))return;
  e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r})
    .catch(()=>caches.match(e.request).then(m=>m||caches.match("index.html"))));
});
self.addEventListener("push",e=>{e.waitUntil((async()=>{
  let list=[];
  try{const s=await self.registration.pushManager.getSubscription();
    if(s){const r=await fetch("/api/take",{method:"POST",body:JSON.stringify({endpoint:s.endpoint})});if(r.ok)list=await r.json()}}catch(_){}
  if(!list.length)list=[{title:"Jadual Harian",body:"Ada kemas kini jadual."}];
  for(const n of list)await self.registration.showNotification(n.title,{body:n.body,icon:"icon-192.png",badge:"icon-192.png"});
})())});
self.addEventListener("notificationclick",e=>{e.notification.close();
  e.waitUntil(clients.matchAll({type:"window"}).then(cs=>cs.length?cs[0].focus():clients.openWindow("/")))});
self.addEventListener("pushsubscriptionchange",e=>{e.waitUntil((async()=>{
  const m=await (await caches.open("cfg")).match("/cfg");if(!m)return;
  const{rooms,lang}=await m.json();const{pub}=await(await fetch("/api/vapid")).json();
  const raw=atob(pub.replace(/-/g,"+").replace(/_/g,"/"));
  const sub=await self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(raw,c=>c.charCodeAt(0))});
  for(const r of rooms)await fetch("/api/sub/"+encodeURIComponent(r),{method:"POST",body:JSON.stringify({sub:sub.toJSON(),lang})});
})())});
