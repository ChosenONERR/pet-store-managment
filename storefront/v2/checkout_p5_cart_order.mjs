// Private checkoutP5CartOrder candidate. The host supplies the approved shelf,
// current WX context and optionally an isolated payment channel.
import {createHash,randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {customerRequest} from "./checkout_p5_cart_access.mjs";
import {reader} from "./shelf_reader.mjs";
import {priceItems} from "./checkout_p5_orders.mjs";
import {quote,validateTerms,label} from "./checkout_coupons.mjs";
import {cartPayChannel} from "./checkout_p5_cart_pay.mjs";
import {reconcilePayment} from "./checkout_p5_reconcile.mjs";
import {boundRefund,settleRefund} from "./checkout_p5_cart_refund.mjs";

const denied={denied:true};
const id=()=>randomUUID().replaceAll("-","");
const valid=s=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const lifetime=15*60000;
const maxPaymentChecks=24;
const hash=parts=>createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,32);
function check(ok){
  if(!ok)throw Error("结算记录待核对");
}

// All documents, including holds, are addressed inside a single private
// collection. Document IDs do not contain raw WX identities or cart contents.
function records(tx,collection,scope){
  const doc=(kind,key)=>tx.collection(collection).doc(hash([kind,scope,key]));
  return {
    async read(kind,key){
      const {data}=await doc(kind,key).get();
      if(data===null)return null;
      check(data?.kind===kind&&data.scope===scope&&data.key===key&&data.value!=null);
      return data.value;
    },
    async write(kind,key,value){
      await doc(kind,key).set({data:{kind,scope,key,value}});
    }
  };
}
function validateWallet(wallet,owner){
  const seen=new Set();
  check(Array.isArray(wallet));
  for(const grant of wallet){
    check(grant.owner===owner&&typeof grant.id==="string"&&grant.id.length>0&&!seen.has(grant.id)&&
      !validateTerms(grant.terms)&&["available","held","redeemed"].includes(grant.status)&&
      (grant.status==="available"?grant.orderId==null:valid(grant.orderId)));
    seen.add(grant.id);
  }
}
function display(bill){
  const {original,subtotal,due,revision,lines,discounts}=bill;
  return {original,subtotal,due,revision,lines,discounts:discounts.map(({label,saved})=>({label,saved}))};
}

export function cartOrderHandler(options){
  return cartOrderService(options).customer;
}

// The timer's empty-queue check and the private worker must select the same orders.
export function dueOrders(db,{collection,appid,mchid},status,time){
  return db.collection(collection).where({kind:"order","value.appid":appid,
    "value.mchid":mchid,"value.status":status,"value.attempted":true,
    "value.next":db.command.gt(0).and(db.command.lte(time))})
    .orderBy("value.next","asc");
}

export function cartOrderService({policy,cloud,readCatalog,now=Date.now,allowOrders=()=>false,allowPickup=()=>false,
  allowRefund=()=>false,payment,shipping}){
  const {appid,mchid,env,collection,maxAge,maxDue,revision,updatedAt}=policy;
  check(/^wx[a-f0-9]{16}$/.test(appid)&&/^\d{10}$/.test(mchid)&&/^[-a-z0-9]{4,64}$/.test(env)&&
    /^checkout_p5_cart_[a-z0-9]{6,32}$/.test(collection)&&positive(maxAge)&&positive(maxDue)&&
    policy.access==="members"&&Array.isArray(policy.members));
  // Fail closed even if the private candidate is started without its coupon.
  const retail=collection==="checkout_p5_cart_store01"&&policy.edition==="retail01";
  if(retail)check(!policy.centSku&&!policy.ticketCampaign&&maxDue>1&&maxDue<=999999999&&
    policy.members.includes(policy.shopOwner)&&policy.returnValidCoupons===true);
  const restricted=collection==="checkout_p5_cart_store01"&&!retail;
  const trial=restricted||collection==="checkout_p5_cart_centmall01";
  // Only the second private store campaign has its own single-use reservation.
  const pickupTrial=restricted&&policy.ticketCampaign?.id===2;
  const trialKey=pickupTrial?appid+":pickup02":appid;
  if(restricted){
    const t=policy.ticketCampaign?.terms;
    check(maxDue===1&&policy.members.includes(policy.shopOwner)&&/^p-\d{39}$/.test(policy.centSku)&&
      positive(policy.ticketCampaign?.id)&&!validateTerms(t)&&t.type==="minus"&&t.value===t.min-1&&
      t.limit===1&&t.per===1&&!t.stack&&t.show);
  }else if(trial){
    const t=policy.ticketCampaign?.terms;
    check(maxDue===1&&new Set(policy.members).size===2&&policy.members.length===2&&
      policy.members.includes(policy.shopOwner)&&policy.members.every(x=>/^[a-f0-9]{64}$/.test(x))&&
      t?.type==="minus"&&t.min===9800&&t.value===9799&&t.limit===1&&t.per===1);
  }
  const role=Symbol("verified checkout");
  const shelf=reader({appId:appid,readers:new Set([role]),root:"cloud://"+env+"/shelf",
    levels:true,revision,updatedAt,read:readCatalog});
  const db=cloud.database({throwOnNotFound:false});
  const channel=cartPayChannel(policy,payment,now);
  const accepting=()=>allowOrders()===true&&(!channel||channel.enabled());
  const manager=actor=>actor===policy.shopOwner&&policy.members.includes(actor);
  const refundEnabled=()=>!!channel&&policy.returnValidCoupons===true&&allowRefund()===true;
  const reportEnabled=()=>!!channel&&shipping?.appid===appid&&shipping.env===env&&shipping.mchid===mchid&&
    typeof shipping.post==="function"&&shipping.enabled()===true;
  async function price(lines,wallet,owner){
    const catalog=await shelf({action:"quote",ids:lines.map(l=>l.id)},{APPID:appid,OPENID:role});
    const stock=new Map(catalog.items.filter(Boolean).map(item=>[item.id,item]));
    const time=now();
    check(positive(time)&&positive(time+lifetime));
    const goods=priceItems({approved:true,revision:catalog.revision,at:catalog.updatedAt,
      find:key=>stock.get(key)},lines,time,maxAge);
    const available=wallet.filter(g=>g.status==="available"&&!testGrant(g))
      .map(g=>({...g.terms,id:g.id,tickets:[{user:owner}]})).sort((a,b)=>a.id<b.id?-1:1);
    const best=quote(goods.subtotal,available,owner,time);
    check(positive(best.due)&&best.due<=maxDue);
    if(restricted){
      const {id,terms}=policy.ticketCampaign;
      const ticket="campaign-"+hash([appid,id]);
      check(goods.lines.length===1&&goods.lines[0].id===policy.centSku&&goods.lines[0].qty===1&&
        goods.subtotal===terms.min&&best.due===1&&best.lines.length===1&&
        best.lines[0].id===ticket&&best.lines[0].saved===terms.value&&
        wallet.some(g=>g.id===ticket&&isDeepStrictEqual(g.terms,terms)));
    }
    return {...goods,due:best.due,discounts:best.lines};
  }

  // Retain historic trial wallets for refunds. Never display or spend these grants in retail.
  const excluded=retail?new Set([1,2].map(n=>"campaign-"+hash([appid,n]))):null;
  const testGrant=g=>excluded?.has(g.id);
  async function handle(tx,owner,event,verified){
    const store=records(tx,collection,hash([appid,mchid,env,owner]));
    // A WeChat transaction may only be used once, across all buyers.
    const ledger=records(tx,collection,hash([mchid,env]));
    async function checkoutState(){
      const s=await ledger.read("checkout",appid)??{paused:false,version:0};
      check(typeof s.paused==="boolean"&&Number.isSafeInteger(s.version)&&s.version>=0);
      return s;
    }
    if(event.action==="pauseCheckout"||event.action==="resumeCheckout"){
      if(!manager(owner))return denied;
      const s=await checkoutState();
      if(event.version!==s.version)return denied;
      const next={paused:event.action==="pauseCheckout",version:s.version+1};
      await ledger.write("checkout",appid,next);
      return {checkout:next};
    }
    const time=now();
    check(positive(time));
    const grants=async()=>{
      const saved=await store.read("wallet",owner);
      const wallet=saved===null?[]:saved;
      validateWallet(wallet,owner);
      return wallet;
    };
    async function loadOrder(draft){
      const o=await store.read("order",draft.orderId);
      check(o&&o.out_trade_no===draft.orderId&&o.appid===appid&&o.mchid===mchid&&
        o.openid===owner&&o.slot===draft.slot&&o.currency==="CNY"&&o.due===o.bill.due&&
        positive(o.due)&&positive(o.until)&&["pending","paid","closed"].includes(o.status));
      return o;
    }
    async function view(o){
      const order={id:o.out_trade_no,status:o.status,until:o.until,bill:display(o.bill),
        confirming:o.status==="pending"&&(o.until<=time||o.attempted===true)};
      if(o.review||(o.refund&&!boundRefund(o)))return {order:{...order,status:"review"}};
      if(o.status==="closed"&&o.bill.discounts.length){
        const wallet=await grants();
        if(wallet.some(g=>g.orderId===order.id)||o.bill.discounts.some(d=>!wallet.some(g=>g.id===d.id)))
          return {order:{...order,status:"review"}};
        order.releasedCount=o.bill.discounts.length;
      }
      if(o.status!=="closed"&&o.refund?.status!=="refunded"&&o.bill.discounts.length){
        const wallet=await grants();
        const expected=o.status==="paid"?"redeemed":"held";
        if(o.bill.discounts.some(d=>!wallet.some(g=>g.id===d.id&&g.orderId===order.id&&g.status===expected)))
          return {order:{...order,status:"review"}};
      }
      if(o.needsAttention){
        order.status="review";
        // Only a transport/retry exhaustion is recoverable here. Never let a
        // manual check override conflicting evidence, a refund or a broken hold.
        if(event.action==="center"&&event.shop&&manager(event.actor)&&channel&&
          o.status==="pending"&&o.attempted===true&&o.attempts===maxPaymentChecks&&
          !o.transaction_id&&!o.confirmation&&!o.pickup&&valid(o.checkoutKey)&&time>=o.until){
          const draft=await store.read("draft",o.checkoutKey);
          if(draft?.orderId===order.id&&draft.slot===o.slot)
            order.recheck=o.next>time?"waiting":"ready";
        }
        return {order};
      }
      if(o.status==="paid"){
        const proof=o.confirmation;
        if(typeof o.transaction_id!=="string"||!o.transaction_id.trim()||
          proof?.orderId!==order.id||proof.transaction!==o.transaction_id||
          proof.amount!==o.due||proof.currency!=="CNY"||proof.payer!==owner||!positive(proof.confirmedAt))
          return {order:{...order,status:"review"}};
        const claim=await ledger.read("transaction",o.transaction_id);
        if(claim?.orderId!==order.id||claim.owner!==owner||claim.appid!==appid||claim.amount!==o.due)
          return {order:{...order,status:"review"}};
        order.receipt={orderId:order.id,amount:o.due,currency:"CNY",confirmedAt:proof.confirmedAt};
        if(o.refund){
          const r=o.refund;
          if(r.status==="processing")order.status="refunding";
          else{
            const entry=await ledger.read("refund",r.refund_id);
            if(entry?.orderId!==order.id||entry.owner!==owner||entry.amount!==o.due||
              entry.ref!==r.out_refund_no||entry.confirmedAt!==r.confirmedAt||
              !positive(r.confirmedAt)||r.confirmedAt<r.requestedAt||
              !isDeepStrictEqual([...entry.returned,...entry.expired].sort(),o.bill.discounts.map(d=>d.id).sort()))
              return {order:{...order,receipt:undefined,status:"review"}};
            order.status="refunded";
            order.refund={confirmedAt:r.confirmedAt,returned:entry.returned.length,expired:entry.expired.length};
          }
        }
      }
      return {order};
    }
    async function settle(o){
      const orderId=o.out_trade_no;
      check(o.attempted===true&&o.checkoutKey===event.key&&verified.id===orderId);
      if(o.review||o.refund)return {};
      const save=patch=>store.write("order",orderId,{...o,...patch});
      async function review(){
        await save({review:true,next:null});
        return {};
      }
      const result=reconcilePayment(o,verified.query,time);
      if(result.action==="manual_review")return review();
      if(o.status!=="pending")return {};
      // A verified success notification may race a stale query. Never close
      // or release tickets on that stale result, or confirm another payment.
      if(o.notifiedTransaction){
        if(result.action==="close_and_release"||
          (result.action==="pay_and_redeem"&&result.transaction_id!==o.notifiedTransaction))return review();
        if(result.action==="request_close")return {};
      }
      if(result.action==="request_close"){
        // Reserve the close attempt before I/O; a lost reply can only prompt
        // another original-order lookup, never a local cancellation.
        if(o.closeAfter>time)return {};
        await save({closeAfter:time+60000,next:o.needsAttention?o.next:time+60000});
        return {close:true};
      }
      const paid=result.action==="pay_and_redeem";
      if(!paid&&result.action!=="close_and_release"){
        if(!o.needsAttention){
          const next=time<o.until?Math.min(time+60000,o.until):time+60000;
          if(!o.next||o.next<=time||o.next>next)await save({next});
        }
        return {};
      }
      const wallet=await grants();
      for(const discount of o.bill.discounts){
        const ticket=wallet.find(g=>g.id===discount.id);
        if(ticket?.orderId!==orderId||ticket.status!=="held")return review();
        ticket.status=paid?"redeemed":"available";
        if(!paid)delete ticket.orderId;
      }
      if(paid){
        const transaction=result.transaction_id;
        if(await ledger.read("transaction",transaction))return review();
        await ledger.write("transaction",transaction,{appid,orderId,owner,amount:o.due});
        await save({status:"paid",transaction_id:transaction,next:null,needsAttention:false,
          confirmation:{transaction,orderId,payer:owner,amount:o.due,currency:"CNY",confirmedAt:time}});
      }else{
        await save({status:"closed",next:null,needsAttention:false});
      }
      if(o.bill.discounts.length)await store.write("wallet",owner,wallet);
      return {};
    }
    if(event.action==="center"){
      const o=await loadOrder(event);
      if(pickupTrial&&(event.pickup||event.refundAction)&&
        (await ledger.read("trial",trialKey))?.orderId!==event.orderId)return denied;
      const {order}=await view(o);
      order.createdAt=o.createdAt;
      if(event.recheck){
        if(order.recheck!=="ready")return denied;
        // Reserve one lookup before I/O. Do not replenish the timer budget.
        await store.write("order",order.id,{...o,next:time+60000});
        return {checkPayment:o.checkoutKey,owner,slot:o.slot};
      }
      if(order.receipt){
        const draft=valid(o.checkoutKey)&&await store.read("draft",o.checkoutKey);
        if(o.attempted!==true||draft?.orderId!==order.id||draft.slot!==o.slot||
          (o.pickup!==undefined&&(!positive(o.pickup?.at)||o.pickup.at<order.receipt.confirmedAt||
            !/^[a-f0-9]{64}$/.test(o.pickup.by)))){
          order.status="review";
          delete order.receipt;
          delete order.refund;
        }else if(o.pickup){
          order.pickedUpAt=o.pickup.at;
          if(manager(event.actor)&&o.pickup.report)order.report=o.pickup.report;
        }
      }
      if(event.reportResult){
        if(o.pickup?.report==="pending"&&o.pickup.at===event.at){
          await store.write("order",order.id,{...o,pickup:{...o.pickup,report:event.reportResult}});
          order.report=event.reportResult;
        }
        return {order};
      }
      if(event.refundAction){
        if(!manager(event.actor)||!refundEnabled()||order.status!=="paid"||o.refund||
          (o.pickup?.report==="pending"&&time<o.pickup.at+30000)||
          (event.refundAction==="refundReturned")!==!!o.pickup||time<(o.pickup?.at??order.receipt.confirmedAt)||
          o.due>maxDue)return denied;
        const refund={orderId:order.id,by:event.actor,requestedAt:time,afterPickup:!!o.pickup,
          transaction_id:o.transaction_id,out_refund_no:id(),amount:o.due,status:"processing",checks:0};
        // A retry of the same request can never acquire another submit instruction.
        await store.write("order",order.id,{...o,refund,next:time+60000});
        return {submitRefund:refund,owner,slot:o.slot};
      }
      if(event.claimRefund||event.finishRefund){
        if(o.refund?.status!=="processing")return {idle:true};
        if(order.status!=="refunding"||!Number.isSafeInteger(o.refund.checks)||
          o.refund.checks<0||(o.refund.checks>=24&&event.claimRefund)){
          await store.write("order",order.id,{...o,review:true,next:null});
          return {attention:true};
        }
        if(event.claimRefund){
          if(!positive(o.next)||o.next>time)return {idle:true};
          const refund={...o.refund,checks:o.refund.checks+1};
          await store.write("order",order.id,{...o,refund,next:time+60000});
          return {lookupRefund:refund};
        }
        if(o.refund.out_refund_no!==event.finishRefund)return {idle:true};
        await settleRefund({o,store,ledger,owner,grants,time,...verified});
        return {checked:true};
      }
      if(event.pickup){
        if(!manager(event.actor)||allowPickup()!==true||order.status!=="paid"||
          time<order.receipt.confirmedAt)return denied;
        if(!order.pickedUpAt){
          const report=reportEnabled();
          await store.write("order",order.id,{...o,pickup:{at:time,by:event.actor,...(report?{report:"pending"}:{})}});
          order.pickedUpAt=time;
          if(report)return {reportOrder:o,at:time};
        }
      }
      return {order};
    }
    const {action,key,lines}=event;
    const campaign=policy.ticketCampaign;
    async function campaignAction(wallet){
      const {id,terms}=campaign;
      check(positive(id)&&!validateTerms(terms)&&terms.per===1);
      const key=hash([appid,id]),ticket="campaign-"+key;
      const state=await ledger.read("campaign",key)??{terms,issued:0,paused:true};
      check(isDeepStrictEqual(state.terms,terms)&&Number.isSafeInteger(state.issued)&&
        state.issued>=0&&state.issued<=terms.limit&&typeof state.paused==="boolean");
      const claimed=wallet.some(g=>g.id===ticket);
      const ended=time>=terms.end;
      const available=!(trial&&manager(owner))&&!claimed&&!state.paused&&terms.show&&!ended&&time>=terms.start&&state.issued<terms.limit;
      if(action==="myTickets"){
        const offer=available?{id,title:label(terms),useStart:terms.useStart,useEnd:terms.useEnd,stack:terms.stack}:null;
        const control=manager(owner)?{id,title:label(terms),issued:state.issued,limit:terms.limit,
          paused:state.paused,ended}:null;
        return {offer,control};
      }
      if(event.campaignId!==id)return denied;
      if(action==="claimTicket"){
        if(trial&&manager(owner))return denied;
        if(claimed)return {message:"已领取，请查看我的券"};
        if(!available)return {message:"暂不可领，请刷新"};
        wallet.push({id:ticket,owner,terms,status:"available"});
        await store.write("wallet",owner,wallet);
        await ledger.write("campaign",key,{...state,issued:state.issued+1});
        return {message:"领取成功"};
      }
      if(!manager(owner)||ended)return denied;
      await ledger.write("campaign",key,{...state,paused:action==="pauseTickets"});
      return {ok:true};
    }
    if(["claimTicket","startTickets","pauseTickets"].includes(action))return campaign?campaignAction(await grants()):denied;
    if(action==="myTickets"){
      if(event.offset!==0)return denied;
      const tickets=(await grants()).filter(g=>!testGrant(g)).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
      const offers=campaign?await campaignAction(tickets):{};
      return {canManage:manager(owner),...(manager(owner)?{checkout:await checkoutState()}:{}),...offers,items:tickets.map(({terms,status},i)=>{
        const {type,min,value,cap,stack,start,end,useStart,useEnd}=terms;
        return {id:i+1,type,min,value,cap,stack,start,end,useStart,useEnd,status};
      })};
    }
    if(action==="preview"){
      const slot=hash(lines);
      const previous=await store.read("cart",slot);
      let draft;
      if(previous!==null){
        check(valid(previous));
        draft=await store.read("draft",previous);
        check(draft?.slot===slot);
        if(draft.orderId){
          const order=await loadOrder(draft);
          if(order.status==="pending"||order.review||
            (order.status==="paid"&&["review","refunding"].includes((await view(order)).order.status))){
            return {key:previous,pending:true,bill:display(order.bill),until:order.until};
          }
        }
      }
      if((await checkoutState()).paused)return {paused:true};
      if(!accepting())return denied;
      if(trial&&(manager(owner)||await ledger.read("trial",trialKey)))return denied;
      const bill=await price(lines,await grants(),owner);
      if(draft?.bill&&draft.until-now()>65000&&isDeepStrictEqual(draft.bill,bill))
        return {key:previous,bill:display(bill),until:draft.until};
      const next=id(),until=time+lifetime;
      check(!await store.read("draft",next));
      if(draft?.bill)await store.write("draft",previous,{slot,abandoned:true});
      await store.write("draft",next,{slot,bill,until});
      await store.write("cart",slot,next);
      return {key:next,bill:display(bill),until};
    }

    const draft=await store.read("draft",key);
    if(!draft)return denied;
    if(draft.orderId){
      const order=await loadOrder(draft);
      if(verified)return settle(order);
      if(action==="launch"){
        const current=await view(order);
        if(current.order.status==="pending"&&!order.notifiedTransaction&&!order.closeAfter&&order.until>time&&!(await checkoutState()).paused)
          current.order.confirming=false;
        return current;
      }
      if(action==="tick"){
        if(order.out_trade_no!==event.id||order.checkoutKey!==key||order.status!=="pending"||
          order.review||order.refund||!order.attempted||!positive(order.next)||order.next>time)return {idle:true};
        // Persist the next retry before calling WeChat. Overlapping ticks
        // cannot claim the same deadline; a worker crash only delays recovery.
        const attempts=(order.attempts??0)+1;
        if(attempts>maxPaymentChecks){
          await store.write("order",event.id,{...order,next:null,needsAttention:true});
          return order.needsAttention?{idle:true}:{attention:true};
        }
        await store.write("order",event.id,{...order,attempts,next:time+60000});
        return {lookup:event.id};
      }
      if(action==="inspect")return view(order);
      if((action==="resolve"||action==="recover")&&channel&&order.attempted&&order.status==="pending"&&!order.review&&!order.refund)
        return {lookup:order.out_trade_no};
      return view(order);
    }
    if(action!=="resolve"&&action!=="submit")return denied;
    if(verified)return denied;
    if(draft.abandoned)return {abandoned:true};
    const {slot,bill,until}=draft;
    check(valid(slot)&&await store.read("cart",slot)===key);
    // A resolve racing submit either sees the committed order, or invalidates
    // this exact quotation before the late submit can hold any tickets.
    if(action==="resolve"||!accepting()||until-time<=65000||(await checkoutState()).paused){
      await store.write("draft",key,{slot,abandoned:true});
      return {abandoned:true};
    }
    const wallet=await grants();
    const current=await price(bill.lines,wallet,owner);
    const createdAt=now();
    if(!isDeepStrictEqual(bill,current)||!positive(until)||until-createdAt<=65000||
      until-createdAt>lifetime||!accepting()){
      await store.write("draft",key,{slot,abandoned:true});
      return {abandoned:true};
    }
    const orderId=id();
    check(!await store.read("order",orderId));
    // Reserve in the order transaction. Closing or refunding never restores the trial.
    if(trial){
      if(!channel||manager(owner)||current.due!==1||current.subtotal!==campaign.terms.min||
        current.discounts.length!==1||current.discounts[0].id!=="campaign-"+hash([appid,campaign.id])||
        await ledger.read("trial",trialKey))return denied;
      await ledger.write("trial",trialKey,{orderId});
    }
    for(const line of current.discounts){
      const ticket=wallet.find(g=>g.id===line.id);
      check(ticket?.status==="available");
      ticket.status="held";
      ticket.orderId=orderId;
    }
    // Only the transaction that inserts this order can return a start instruction.
    const order={appid,mchid,openid:owner,slot,out_trade_no:orderId,status:"pending",
      currency:"CNY",due:current.due,bill:current,createdAt,until,attempted:!!channel,
      ...(channel?{checkoutKey:key,next:createdAt+10000}:{})};
    if(current.discounts.length)await store.write("wallet",owner,wallet);
    await store.write("order",orderId,order);
    await store.write("draft",key,{slot,orderId});
    if(channel)return {start:order};
    return {order:{id:orderId,status:"pending",bill:display(current),until,confirming:false}};
  }

  async function run(owner,input,openid){
    const transact=(event,verified)=>db.runTransaction(tx=>handle(tx,owner,event,verified));
    const result=await transact(input);
    const inspect={action:"inspect",key:input.key};
    if(result.start){
      const launch=accepting()&&await channel.start(result.start,openid);
      const current=await transact({...inspect,action:"launch"});
      if(launch&&accepting()&&current.order?.status==="pending"&&current.order.id===result.start.out_trade_no&&
        !current.order.confirming&&current.order.until>now())return {...current,launch};
      return current;
    }
    if(!result.lookup)return result;
    await syncPayment(owner,input.key,result.lookup);
    return transact(inspect);
  }

  async function syncPayment(owner,key,orderId){
    const query=async()=>{
      const reply=await channel.query(orderId);
      return db.runTransaction(tx=>handle(tx,owner,{action:"inspect",key},{id:orderId,query:reply}));
    };
    if((await query()).close){
      await channel.close(orderId);
      await query();
    }
  }

  async function checkRefund(owner,slot,refund,submit=false){
    const {orderId,out_refund_no}=refund;
    const submission=submit&&refundEnabled()?await channel.refund(refund):null;
    const query=await channel.refundQuery(out_refund_no);
    const event={action:"center",orderId,slot,finishRefund:out_refund_no};
    await db.runTransaction(tx=>handle(tx,owner,event,{submission,query}));
    return db.runTransaction(tx=>handle(tx,owner,{action:"center",orderId,slot}));
  }

  // The query locates records only. Re-read each scoped order and its proof
  // in the transaction that returns it or records the handover.
  async function history(actor,input){
    const mine=input.action==="myOrders",pickup=input.action==="confirmPickup";
    const refundAction=["refundOrder","refundReturned"].includes(input.action)?input.action:null;
    const recheck=input.action==="recheckPayment";
    const single=pickup||!!refundAction||recheck;
    const canManage=manager(actor);
    if(!mine&&!canManage)return denied;
    const query=db.collection(collection).where({kind:"order","value.appid":appid,"value.mchid":mchid,
      ...(mine?{"value.openid":actor}:{}),...(single?{"value.out_trade_no":input.orderId}:{})});
    const {data}=await (single?query.limit(2):query.orderBy("value.createdAt","desc")
      .orderBy("_id","desc").skip(input.offset).limit(11)).get();
    if(single&&data.length!==1)return denied;
    const response=await db.runTransaction(async tx=>{
      const orders=[];
      for(const {key,value} of data.slice(0,10)){
        check(valid(key)&&key===value.out_trade_no&&valid(value.slot)&&/^[a-f0-9]{64}$/.test(value.openid)&&
          (!mine||value.openid===actor)&&(!single||input.orderId===key));
        const result=await handle(tx,value.openid,{action:"center",orderId:key,slot:value.slot,actor,shop:!mine,recheck,pickup,refundAction});
        if(single)return result;
        orders.push(result.order);
      }
      return {orders,more:data.length>10,canManage,canPickup:!mine&&canManage&&allowPickup()===true,
        canRefund:!mine&&canManage&&refundEnabled()};
    });
    if(response.checkPayment){
      await syncPayment(response.owner,response.checkPayment,input.orderId);
      return db.runTransaction(tx=>handle(tx,response.owner,{action:"center",orderId:input.orderId,
        slot:response.slot,actor,shop:true}));
    }
    if(response.submitRefund)return checkRefund(response.owner,response.slot,response.submitRefund,true);
    // Only the first committed handover can send. A lost reply is not permission to resend.
    if(response.reportOrder){
      const o=response.reportOrder;
      let ok=false;
      try{ok=await channel.reportPickup(o,shipping);}catch{ /* preserve local pickup */ }
      return db.runTransaction(tx=>handle(tx,o.openid,{action:"center",actor,slot:o.slot,
        orderId:o.out_trade_no,at:response.at,reportResult:ok?"reported":"review"}));
    }
    return response;
  }

  async function customer(event,context){
    try{
      const request=customerRequest(policy,cloud,event,context);
      if(!request)return denied;
      return await delegated(request);
    }catch{return {unavailable:true};}
  }
  // Host only; the private entry consumes a bound, one-use request first.
  function delegated({owner,input,openid}){
    if(["myOrders","shopOrders","confirmPickup","refundOrder","refundReturned","recheckPayment"].includes(input.action))return history(owner,input);
    return run(owner,input,openid);
  }
  // Host-only: use the owner digest and checkoutKey from an existing due order.
  // No raw identity, launch, or cancellation of unsubmitted drafts on this path.
  async function recover(owner,key){
    if(!channel||!valid(key)||typeof owner!=="string"||!/^[a-f0-9]{64}$/.test(owner))return denied;
    try{return await run(owner,{action:"recover",key});}
    catch{return {unavailable:true};}
  }
  // Called only by the private verified-notice adapter. The phone cannot
  // submit notification data. An acknowledgement never means "paid".
  async function enqueue(notice){
    const payer=notice?.payer?.openid,orderId=notice?.out_trade_no;
    if(!channel||typeof payer!=="string"||!payer.trim()||!valid(orderId)||
      notice.appid!==appid||notice.mchid!==mchid||notice.trade_type!=="JSAPI"||
      notice.trade_state!=="SUCCESS"||typeof notice.transaction_id!=="string"||
      !notice.transaction_id.trim()||notice.transaction_id.length>32)return false;
    const owner=createHash("sha256").update([appid,env,payer].join(":")).digest("hex");
    return db.runTransaction(async tx=>{
      const store=records(tx,collection,hash([appid,mchid,env,owner]));
      const o=await store.read("order",orderId),a=notice.amount;
      if(!o||o.out_trade_no!==orderId||o.appid!==appid||o.mchid!==mchid||o.openid!==owner||
        !o.attempted||!valid(o.checkoutKey)||o.currency!=="CNY"||!positive(o.due)||o.due!==o.bill.due||
        a?.total!==o.due||a.payer_total!==o.due||a.currency!=="CNY"||a.payer_currency!=="CNY")return false;
      const draft=await store.read("draft",o.checkoutKey);
      if(draft?.orderId!==orderId||draft.slot!==o.slot)return false;
      const transaction=notice.transaction_id;
      if(o.status==="paid"&&o.transaction_id===transaction)return true;
      if(o.review)return false;
      if(o.status!=="pending"||o.refund||(o.notifiedTransaction&&o.notifiedTransaction!==transaction)){
        await store.write("order",orderId,{...o,review:true,next:null});
        return false;
      }
      // One fresh verified signal can wake an exhausted order. Replaying
      // that same signal must never reset the retry budget.
      if(!o.notifiedTransaction)
        await store.write("order",orderId,{...o,notifiedTransaction:transaction,next:now(),
          attempts:0,needsAttention:false});
      return true;
    });
  }

  async function tick(){
    check(channel);
    const due=async status=>dueOrders(db,policy,status,now()).limit(5).get();
    const [{data},{data:refunds}]=await Promise.all([due("pending"),due("paid")]);
    const summary={checked:0,attention:0,failed:0};
    await Promise.all(refunds.map(async({value:o})=>{
      try{
        check(valid(o.out_trade_no)&&valid(o.slot)&&/^[a-f0-9]{64}$/.test(o.openid));
        const claim=await db.runTransaction(tx=>handle(tx,o.openid,{action:"center",orderId:o.out_trade_no,
          slot:o.slot,claimRefund:true}));
        if(claim.idle)return;
        if(claim.attention){summary.attention++;return;}
        const result=await checkRefund(o.openid,o.slot,claim.lookupRefund);
        if(result.order.status==="review")summary.attention++;
        else summary.checked++;
      }catch{summary.failed++;}
    }));
    await Promise.all(data.map(async({value:o})=>{
      try{
        check(valid(o.checkoutKey)&&valid(o.out_trade_no)&&/^[a-f0-9]{64}$/.test(o.openid));
        const result=await run(o.openid,{action:"tick",key:o.checkoutKey,id:o.out_trade_no});
        if(result.idle)return;
        if(result.attention||result.order?.status==="review")summary.attention++;
        else if(result.order)summary.checked++;
        else summary.failed++;
      }catch{summary.failed++;}
    }));
    return summary;
  }
  return {customer,delegated,recover,enqueue,tick};
}
