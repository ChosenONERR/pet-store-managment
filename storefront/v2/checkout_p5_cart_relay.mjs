import {path as relayPath,relay} from "./checkout_p5_notice.mjs";

export const route="/p5/cart/notify";

// Public function: no credentials or transaction operations. Reuse the
// bounded raw-body relay without aliasing the operator's HTTP route.
export async function cartNoticeRelay(req,forward){
  if(req.url!==route)return {status:404};
  return relay({url:relayPath,method:req.method,headers:req.headers,
    [Symbol.asyncIterator]:()=>req[Symbol.asyncIterator]()},packet=>forward({...packet,_action:"cart_notice"}));
}
