// Private offline trial. Never mint a scene or mark a printed label as installed.
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {fileURLToPath,pathToFileURL} from "node:url";
import {spawnSync} from "node:child_process";
import {checkedHistory} from "./checkout_baseline.mjs";
import {openPilot} from "./checkout_labels.mjs";

export function printRows(pilot,captions,selection=[]){
  const wanted=new Set(selection);
  if(wanted.size!==selection.length)throw Error("重复货号");
  const rows=[];
  for(const {scene,current,flags} of pilot.changes()){
    if(!current){
      if(!wanted.size)throw Error("存在失效或待核映射");
      continue;
    }
    const {kw,name,spec,cents}=current;
    if(wanted.size&&!wanted.has(kw))continue;
    const matches=captions.filter(c=>c.name===name&&c.spec===spec);
    if(matches.length!==1||!/^\d{4}$/.test(kw)||pilot.resolve(scene).state!=="ok")
      throw Error("需核对货号和规格");
    const {title,variant,hold}=matches[0];
    if(!title?.trim()||!variant?.trim()||!Number.isSafeInteger(cents)||cents<=0)
      throw Error("需核对短名、规格或价格");
    const reason=hold||(flags.includes("stock")?"库存不足":"");
    rows.push({...current,title,variant,reason,scene:reason?null:scene});
  }
  if(wanted.size&&rows.length!==wanted.size||!rows.some(r=>r.scene))throw Error("未找到可补打的规格");
  return rows.sort((a,b)=>a.shelf-b.shelf||a.kw.localeCompare(b.kw));
}

async function checklist(dir,day,rows,images){
  const require=createRequire(new URL("runtime.cjs",pathToFileURL(process.cwd()+"/")));
  const {Workbook,SpreadsheetFile}=await import(pathToFileURL(require.resolve("@oai/artifact-tool")));
  const wb=Workbook.create(),sheet=wb.worksheets.add("打印清单");
  sheet.showGridLines=false;
  const g=a=>sheet.getRange(a), end=6+rows.length;
  const font={name:"Helvetica Neue",size:10,color:"#202020"};
  g("A1:I"+end).format.font=font;
  g("A1:I"+end).format.verticalAlignment="center";
  [2.83203125,10,12,20,20,8,12,13,19].forEach((width,i)=>{
    g(String.fromCharCode(65+i)+"1").format.columnWidth=width;
  });
  for(const i of [2,3,5])g("B"+i+":I"+i).merge();
  g("B2").values=[["五、六号架  /  打印清单"]];
  g("B2:I2").format.font={...font,size:14,bold:true};
  g("B2:I2").format.rowHeight=25;
  g("B2:I2").format.borders={bottom:{style:"thin",color:"#262626"}};
  g("B3").values=[["商品快照  "+day+"    ·    仅供内测，试用码不能用微信直接打开商品。"]];
  g("B5").values=[["按货号核对实物，待核项不出签。裁切请使用等尺寸 PDF，打印不代表已贴签。"]];
  g("B6:I6").values=[["货架","贴签货号","商品短名","规格","单位","售价（元）","试用码","核对事项"]];
  g("B6:I6").format.fill="#F2F2F2";
  g("B6:I6").format.font={...font,bold:true};
  g("B6:I6").format.horizontalAlignment="center";
  g("B6:I6").format.rowHeight=14;
  g("B7:I"+end).values=rows.map(r=>[r.shelf+" 号架","KW"+r.kw,r.title,r.variant,
    r.unit,r.reason?null:r.cents/100,null,r.reason||""]);
  g("G7:G"+end).setNumberFormat('"¥"0.00');
  // Leave room for the 20 mm trial code and its white border.
  g("B7:I"+end).format.rowHeight=62;
  for(const [i,r] of rows.entries()){
    if(!r.scene){
      g("I"+(7+i)).format.font={...font,color:"#9A4111",bold:true};
      continue;
    }
    sheet.images.add({dataUrl:"data:image/png;base64,"+images[r.kw],anchor:{
      from:{row:6+i,col:7,rowOffsetPx:3,colOffsetPx:5},extent:{widthPx:76,heightPx:76}}});
  }
  wb.recalculate();
  await wb.inspect({kind:"table",range:"打印清单!B6:I"+end,include:"values,formulas",tableMaxRows:20,tableMaxCols:8});
  const errors=await wb.inspect({kind:"match",searchTerm:"#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!",options:{useRegex:true,maxResults:300}});
  if(/#REF!|#DIV\/0!|#VALUE!|#NAME\?|#N\/A|#NUM!|#NULL!/.test(errors.ndjson))throw Error("清单校验失败");
  const png=await wb.render({sheetName:"打印清单",range:"A1:I"+end,scale:1,format:"png"});
  const detail=await wb.render({sheetName:"打印清单",range:"B7:G10",scale:1,format:"png"});
  await writeFile(new URL("rows.png",dir),new Uint8Array(await detail.arrayBuffer()),{flag:"wx"});
  await writeFile(new URL("check.png",dir),new Uint8Array(await png.arrayBuffer()),{flag:"wx"});
  await (await SpreadsheetFile.exportXlsx(wb)).save(fileURLToPath(new URL("checklist.xlsx",dir)));
}

async function run(){
  const [batch,job,mode,...selection]=process.argv.slice(2);
  if(!/^pilot\d{2,6}$/.test(batch)||!/^print\d{2,6}$/.test(job)||!["full","kw"].includes(mode))
    throw Error("批次、输出编号或模式异常");
  const root=new URL("../../outputs/checkout_p2_"+batch+"/",import.meta.url);
  const load=async name=>JSON.parse(await readFile(new URL(name+".json",root),"utf8"));
  const {history}=await checkedHistory(),day=history.at(-1).info.day;
  const rows=printRows(openPilot(await load("trial"),history),await load("captions"),selection);
  const dir=new URL("../../outputs/checkout_p2_"+job+"/",import.meta.url);
  await mkdir(dir);
  const result=spawnSync(process.env.PRINT_PYTHON||"python",["-X","utf8",fileURLToPath(new URL("checkout_print.py",import.meta.url))],
    {cwd:fileURLToPath(dir),input:JSON.stringify({mode,day,rows}),encoding:"utf8",windowsHide:true});
  if(result.status!==0)throw Error("PDF 构建失败");
  if(mode==="full")await checklist(dir,day,rows,JSON.parse(result.stdout));
  console.log({job,day,printed:rows.filter(r=>r.scene).length,held:rows.filter(r=>r.reason).map(r=>r.kw)});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  run().catch(e=>{console.error("未完成，勿使用本次输出；核对批次、规格、依赖和输出编号。",e.code||e.name,e.stack?.split("\n").find(s=>s.includes("checkout_print.mjs:"))?.match(/mjs:\d+/)?.[0]);process.exitCode=1;});
