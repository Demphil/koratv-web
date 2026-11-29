const fs = require('node:fs');
const path = require('node:path');
const sharp = require(process.env.SHARP_MODULE || 'sharp');
const root = path.resolve(__dirname, '..');

async function build() {
  const logo = fs.readFileSync(path.join(root, 'assets/images/koratv-logo.svg'));
  const mark = fs.readFileSync(path.join(root, 'assets/images/koratv-mark.svg'));
  const favicon = await sharp(mark).resize(180, 180).png().toBuffer();
  fs.writeFileSync(path.join(root, 'assets/images/koratv-favicon.png'), favicon);
  const foreground = await sharp(logo).resize(1000).png().toBuffer();
  await sharp({ create: { width: 1200, height: 630, channels: 4, background: '#10070a' } })
    .composite([{ input: foreground, gravity: 'center' }]).png()
    .toFile(path.join(root, 'assets/images/koratv-social.png'));
  const icon = Buffer.alloc(22);
  icon.writeUInt16LE(1, 2); icon.writeUInt16LE(1, 4);
  icon[6] = 180; icon[7] = 180;
  icon.writeUInt16LE(1, 10); icon.writeUInt16LE(32, 12);
  icon.writeUInt32LE(favicon.length, 14); icon.writeUInt32LE(22, 18);
  const ico = Buffer.concat([icon, favicon]);
  for (const file of ['favicon.ico', 'assets/images/favicon.ico']) fs.writeFileSync(path.join(root, file), ico);
  console.log('Built KoraTV red shield favicon and social image; KoraFabor assets unchanged.');
}
if (require.main === module) build().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { build };
