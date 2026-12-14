import sharp from 'sharp';

// Authored geometric fixtures. Only the frame comes from the reference: no
// source pixels enter either study or drawing preparation.
export async function independentStudy(file, target, w = 64) {
  const { width, height } = await sharp(target).metadata();
  const h = Math.round(w * height / width), rgb = Buffer.alloc(w * h * 3);
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    let colour=[255,255,255];
    if(x>=w*.1&&x<w*.9&&y>=h*.1&&y<h*.9) colour=[200,179,148];
    if(x>=w*.15&&x<w*.7&&y>=h*.35&&y<h*.8) colour=[135,156,186];
    if(x>=w*.55&&x<w*.85&&y>=h*.5&&y<h*.85) colour=[102,84,70];
    if(x>=w*.3&&x<w*.35&&y>=h*.45&&y<h*.5) colour=[255,255,255];
    rgb.set(colour,3*(y*w+x));
  }
  await sharp(rgb,{raw:{width:w,height:h,channels:3}}).png().toFile(file);
  return file;
}

export async function independentReference(file, width, height) {
  await sharp(Buffer.from(`<svg width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#e4f1b1"/>
    <circle cx="${width * .7}" cy="${height * .35}" r="${Math.min(width,height) * .2}" fill="#438d8a"/>
    <path d="M0 ${height} L${width * .3} 0 L${width * .55} ${height}Z" fill="#ae6f85"/>
  </svg>`)).png().toFile(file);
  return file;
}
