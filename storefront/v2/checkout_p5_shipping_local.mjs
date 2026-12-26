// Local interactive check only. Never accept a secret in argv, files, or logs.
import {readFile} from "node:fs/promises";
import {pickupReporter} from "./checkout_p5_pickup_report.mjs";

async function masked(){
  const input=process.stdin;
  if(!input.isTTY||!process.stdout.isTTY)throw Error();
  process.stdout.write("仅在本机输入小程序 AppSecret（不显示、不保存，按回车查询，Esc 退出）：");
  input.setRawMode(true);
  let value="";
  try{
    for await(const chunk of input){
      for(const c of chunk.toString()){
        if(c==="\x03"||c==="\x1b")return "";
        if(c==="\r"||c==="\n")return value;
        if(c==="\b"||c==="\x7f")value=value.slice(0,-1);
        else if(value.length<128)value+=c;
      }
    }
    return "";
  }finally{
    input.setRawMode(false);
    input.pause();
    process.stdout.write("\n");
  }
}
try{
  const get=async path=>JSON.parse(await readFile(new URL("../../outputs/"+path,import.meta.url),"utf8"));
  const {policy}=await get("checkout_store_retail01/stage01/pay03/policy.json");
  const phone=await get("checkout_store_F4XCox/phone/project.config.json");
  if(phone.appid!==policy.appid||policy.collection!=="checkout_p5_cart_store01"||process.argv.length>3)
    throw Error();
  if(process.argv[2]==="--check"){
    if((await pickupReporter(policy,undefined).check()).state!=="not_configured")throw Error();
    console.log("本机配置匹配，未联网、未读取密钥。");
  }else if(process.argv.length===2){
    const secret=await masked();
    if(secret){
      if(!/^[A-Za-z0-9_-]{16,128}$/.test(secret))throw Error();
      const result=await pickupReporter(policy,secret).check();
      if(result.state)console.log("调用凭证未确认，错误码：",result.code??"未知");
      else for(const [k,title] of [["is_trade_managed","发货管理"],["completed","交易结算管理确认"]]){
        const {value,code}=result[k];
        console.log(title,value===true?"是":value===false?"否":"未确认","错误码：",code??"未知");
      }
    }
  }else throw Error();
}catch{console.error("未完成：请检查本机输入、网络和工程路径。请勿把密钥发到聊天中。");process.exitCode=1;}
