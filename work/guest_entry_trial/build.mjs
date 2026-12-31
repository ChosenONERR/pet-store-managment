import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const base = new URL('./',import.meta.url);
const out = new URL('../../outputs/guest_entry_trial_' + Date.now() + '/',base);
await mkdir(out);
await mkdir(new URL('mini/',out));
await mkdir(new URL('cloud/guest_trial/',out),{ recursive:true });
async function json(name,value) {
  await writeFile(new URL(name,out), JSON.stringify(value,null,2), { flag:'wx' });
}
async function copy(file,dest) {
  await copyFile(new URL(file,base),new URL(dest,out));
}
for (const file of ['app.js','app.json','entry.js','entry.wxml','entry.wxss']) {
  await copy('mini/' + file,'mini/' + file);
}
for (const file of ['scanner.js','samples.js']) {
  await copy('../guest_ble_probe/mini/' + file,'mini/' + file);
}
for (const file of ['index.js','service.js','persist.js','../guest_entry_policy.js','../guest_entry_notice.js']) {

  await copy(file,'cloud/guest_trial/' + file.split('/').pop());
}
await json('cloud/guest_trial/package.json', {
  name:'guest-trial', private:true, main:'index.js', dependencies:{'wx-server-sdk':'3.0.1', sax:'1.8.1'},
  overrides:{sax:'1.8.1'}
});
await json('project.config.json', {
  appid:'touristappid', projectname:'guest_entry_trial', compileType:'miniprogram',
  miniprogramRoot:'mini/', cloudfunctionRoot:'cloud/', setting:{ es6:true }
});
console.log(fileURLToPath(out));
