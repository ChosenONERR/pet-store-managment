// Marketing titles are not a source of sale quantities.
module.exports=function saleUnit(row){
  if(row.stripsPerBox)return "条";
  const spec=row.spec?.trim()||"";
  const prefix=spec.match(/^(?:一|1)\s*([袋盒包瓶罐])/);
  const suffix=spec.match(/[/／]\s*([袋盒包瓶罐])$/);
  if(prefix&&suffix&&prefix[1]!==suffix[1])return "件";
  return prefix?.[1]||suffix?.[1]||"件";
};
