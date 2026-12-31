export type ArtworkInput = { title:string; price:number; photo_url:string; brand_name:string; logo_url:string|null; accent:string };

function loadImage(url:string):Promise<HTMLImageElement> {
  return new Promise((resolve,reject)=>{
    if(!/^https:\/\//i.test(url)){reject(new Error('La imagen debe usar HTTPS.'));return;}
    const image=new Image();
    const timer=window.setTimeout(()=>finish(new Error('La imagen tardó demasiado en cargar.')),15000);
    const finish=(error?:Error)=>{window.clearTimeout(timer);image.onload=null;image.onerror=null;
      if(error)reject(error);else resolve(image);};
    image.crossOrigin='anonymous';image.onload=()=>finish();image.onerror=()=>finish(new Error('No se pudo cargar la imagen autorizada.'));
    image.src=url;
  });
}
function contain(ctx:CanvasRenderingContext2D,img:HTMLImageElement,x:number,y:number,w:number,h:number) {
  const scale=Math.min(w/img.naturalWidth,h/img.naturalHeight);
  const width=img.naturalWidth*scale,height=img.naturalHeight*scale;
  ctx.drawImage(img,x+(w-width)/2,y+(h-height)/2,width,height);
}
function lines(ctx:CanvasRenderingContext2D,text:string,max:number):string[] {
  const out:string[]=[]; let line='';
  for(const word of text.split(/\s+/)){
    const next=line?line+' '+word:word;
    if(line && ctx.measureText(next).width>max){out.push(line);line=word;}else line=next;
  }
  if(line)out.push(line);
  return out;
}
export async function createMarketingArtwork(input:ArtworkInput):Promise<Blob> {
  if(!input.title.trim() || !Number.isFinite(input.price) || input.price<=0)throw new Error('Datos de producto inválidos.');
  const [photo,logo]=await Promise.all([loadImage(input.photo_url),input.logo_url?loadImage(input.logo_url):Promise.resolve(null)]);
  const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1350;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('No se pudo crear la imagen.');
  const accent=/^#[\da-f]{6}$/i.test(input.accent)?input.accent:'#16803c';
  ctx.fillStyle='#f6f7f5';ctx.fillRect(0,0,1080,1350);
  ctx.fillStyle=accent;ctx.fillRect(0,0,1080,14);
  if(logo)contain(ctx,logo,48,34,100,86);
  ctx.textAlign='left';ctx.fillStyle='#17221b';ctx.font='700 34px Arial, sans-serif';
  ctx.fillText(input.brand_name,logo?170:48,90,850);
  ctx.fillStyle='#ffffff';ctx.fillRect(48,145,984,850);
  contain(ctx,photo,72,169,936,802);
  ctx.fillStyle='#17221b';ctx.font='700 52px Arial, sans-serif';
  const title=lines(ctx,input.title,970).slice(0,2);
  title.forEach((line,i)=>ctx.fillText(line,48,1060+i*60,970));
  ctx.fillStyle=accent;ctx.font='700 62px Arial, sans-serif';
  ctx.fillText('$ '+input.price.toLocaleString('es-AR',{maximumFractionDigits:2}),48,1260,960);
  return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>{
    canvas.width=0;canvas.height=0;
    if(blob)resolve(blob);else reject(new Error('No se pudo exportar la imagen.'));
  },'image/png'));
}
