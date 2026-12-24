const ALLOWED_ORIGIN = "https://cwplayeventos.github.io";
const ADMIN_EMAIL = "acampbaca@gmail.com";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_ZSXi-_EGS_lR9B_EUvjslw_Tu0YFjQr";

const headers = origin => ({
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : "null",
  "access-control-allow-headers": "authorization,content-type",
  "access-control-allow-methods": "GET,POST,PATCH,OPTIONS",
  "vary": "Origin"
});
const json = (data,status=200,origin=ALLOWED_ORIGIN) =>
  new Response(JSON.stringify(data),{status,headers:headers(origin)});
const clean = value => String(value ?? "").trim().slice(0,300);
const money = n => Number(n).toFixed(2);

async function db(env,path,init={}) {
  const response=await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`,{
    ...init,
    headers:{
      apikey:env.SUPABASE_SECRET_KEY,
      authorization:`Bearer ${env.SUPABASE_SECRET_KEY}`,
      "content-type":"application/json",
      ...(init.headers||{})
    }
  });
  const body=await response.text();
  if(!response.ok) throw new Error(`Supabase ${response.status}: ${body}`);
  return body?JSON.parse(body):null;
}
async function activeOptions(env) {
  return db(env,"lodging_options?select=id,slug,name,description,icon,billing_model,unit_price,extra_person_price,billing_description,capacity,max_participants,active&active=eq.true&order=sort_order.asc");
}
async function currentTier(env, optionId) {
  const now = encodeURIComponent(new Date().toISOString());
  const rows = await db(env,`lodging_price_tiers?select=id,name,price,starts_at,ends_at&lodging_option_id=eq.${optionId}&active=eq.true&starts_at=lte.${now}&ends_at=gte.${now}&order=sort_order.desc&limit=1`);
  return rows?.[0] || null;
}
function constantTimeEqual(a,b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function validMpSignature(request, dataId, secret) {
  const signature=request.headers.get("x-signature")||"";
  const requestId=request.headers.get("x-request-id")||"";
  const parts=Object.fromEntries(signature.split(",").map(p=>p.trim().split("=",2)));
  if(!parts.ts||!parts.v1||!requestId||!dataId||!secret) return false;
  const manifest=`id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${parts.ts};`;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const digest=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(manifest));
  const expected=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
  return constantTimeEqual(expected,parts.v1.toLowerCase());
}
async function handleMpWebhook(request,env,url,origin) {
  if(!env.MERCADOPAGO_WEBHOOK_SECRET || !env.MERCADOPAGO_ACCESS_TOKEN)
    return json({error:"Webhook ainda não configurado."},503,origin);
  const dataId=url.searchParams.get("data.id")||url.searchParams.get("id");
  const notification=await request.clone().json().catch(()=>({}));
  if(!await validMpSignature(request,dataId,env.MERCADOPAGO_WEBHOOK_SECRET))
    return json({error:"Assinatura inválida."},401,origin);
  const paymentResponse=await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(dataId)}`,{
    headers:{authorization:`Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}`}
  });
  const payment=await paymentResponse.json();
  if(!paymentResponse.ok) throw new Error("Não foi possível consultar o pagamento no Mercado Pago.");
  const registrationId=payment.external_reference;
  if(!registrationId) return json({received:true,ignored:"missing_external_reference"},200,origin);
  const registrations=await db(env,`registrations?id=eq.${registrationId}&select=id,total_amount,payment_status,reservation_expires_at`);
  const registration=registrations?.[0];
  if(!registration) return json({received:true,ignored:"registration_not_found"},200,origin);
  if(payment.currency_id!=="BRL" || Math.abs(Number(payment.transaction_amount)-Number(registration.total_amount))>0.009)
    return json({error:"Valor ou moeda do pagamento não corresponde à inscrição."},409,origin);
  const eventRows=await db(env,"payment_events?on_conflict=provider,provider_event_id",{
    method:"POST",
    headers:{prefer:"resolution=ignore-duplicates,return=representation"},
    body:JSON.stringify([{registration_id:registration.id,provider:"mercadopago",provider_event_id:String(notification.id||`${dataId}:${payment.status}:${payment.date_last_updated||payment.date_approved||"event"}`),event_type:String(payment.status||"unknown"),payload:{notification_id:notification.id||null,payment_id:String(dataId),status:payment.status,external_reference:registrationId}}])
  });
  if(!eventRows?.length) {
    const latest=await db(env,`registrations?id=eq.${registration.id}&select=payment_status,email_status&limit=1`);
    if(payment.status==="approved" && latest?.[0]?.payment_status==="approved" && latest[0].email_status!=="sent") {
      try { await sendConfirmationEmail(env,registration.id,false); } catch(error) {}
    }
    return json({received:true,duplicate:true},200,origin);
  }
  const statusMap={approved:"approved",pending:"pending",in_process:"pending",rejected:"rejected",cancelled:"cancelled",refunded:"refunded",charged_back:"refunded"};
  const nextStatus=statusMap[payment.status];
  if(nextStatus) {
    const update={payment_status:nextStatus,mercadopago_payment_id:String(dataId)};
    if(nextStatus==="approved") update.paid_at=payment.date_approved||new Date().toISOString();
    await db(env,`registrations?id=eq.${registration.id}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify(update)});
    if(nextStatus==="approved") {
      try { await sendConfirmationEmail(env,registration.id,false); }
      catch(error) {
        // O pagamento permanece aprovado; o painel permite tentar novamente.
        await db(env,`registrations?id=eq.${registration.id}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({email_status:"failed",email_error:String(error.message||error).slice(0,1000)})}).catch(()=>{});
      }
    }
    if(nextStatus==="approved" && registration.reservation_expires_at && new Date(registration.reservation_expires_at)<new Date()) {
      await db(env,"registration_audit",{method:"POST",headers:{prefer:"return=minimal"},body:JSON.stringify([{registration_id:registration.id,actor_email:"mercadopago-webhook",action:"approved_after_reservation_expiry",reason:"Pagamento aprovado pelo Mercado Pago após a expiração da reserva; verificar capacidade e contato com participante.",metadata:{payment_id:String(dataId)}}])});
    }
  }
  return json({received:true,status:payment.status},200,origin);
}

async function sendConfirmationEmail(env, registrationId, manual=false) {
  if(!env.APPS_SCRIPT_URL || !env.APPS_SCRIPT_SECRET) throw new Error("Serviço de e-mail não configurado no Worker.");
  const rows=await db(env,`registrations?id=eq.${registrationId}&select=*,lodging_options(name),registration_participants(full_name,whatsapp,participant_order)`);
  const r=rows?.[0];
  if(!r) throw new Error("Inscrição não encontrada.");
  if(r.payment_status!=="approved") throw new Error("A confirmação por e-mail só pode ser enviada após pagamento aprovado.");
  if(!manual && r.email_status==="sent") return {sent:false,skipped:true};
  const claimed=await db(env,`registrations?id=eq.${registrationId}&email_status=neq.sending&select=id`,{
    method:"PATCH",headers:{prefer:"return=representation"},
    body:JSON.stringify({email_status:"sending",email_error:null})
  });
  if(!claimed?.length) throw new Error("Este e-mail já está sendo processado. Aguarde alguns instantes.");
  const participants=(r.registration_participants||[]).sort((a,b)=>Number(a.participant_order)-Number(b.participant_order));
  const payload={secret:env.APPS_SCRIPT_SECRET,registrationId:r.id,email:r.email,responsibleName:r.responsible_name,
    lodgingName:r.lodging_options?.name||"Acomodação",amount:money(r.total_amount),
    participants:participants.map(p=>({full_name:p.full_name,whatsapp:p.whatsapp}))};
  try {
    const response=await fetch(env.APPS_SCRIPT_URL,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok || result.ok!==true) throw new Error(result.error||"Apps Script não confirmou o envio.");
    await db(env,`registrations?id=eq.${registrationId}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({
      email_status:"sent",email_sent_at:new Date().toISOString(),email_error:null,email_retry_count:Number(r.email_retry_count||0)+(manual?1:0)
    })});
    return {sent:true};
  } catch(error) {
    await db(env,`registrations?id=eq.${registrationId}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({
      email_status:"failed",email_error:String(error.message||error).slice(0,1000),email_retry_count:Number(r.email_retry_count||0)+1
    })});
    throw error;
  }
}

async function createPayment(env,registration,formData,idempotencyKey,origin) {
  if(!env.MERCADOPAGO_ACCESS_TOKEN) throw new Error("Credencial do Mercado Pago não configurada.");
  if(!/^[0-9a-f-]{36}$/i.test(idempotencyKey||"")) throw new Error("Chave de idempotência inválida.");
  const eventKey=`brick-request:${idempotencyKey}`;
  const prior=await db(env,`payment_events?provider=eq.mercadopago&provider_event_id=eq.${encodeURIComponent(eventKey)}&select=registration_id,payload&limit=1`);
  if(prior?.length && prior[0].registration_id!==registration.id) throw new Error("Chave de pagamento já utilizada.");
  if(!prior?.length) {
    const inserted=await db(env,"payment_events?on_conflict=provider,provider_event_id",{
      method:"POST",headers:{prefer:"resolution=ignore-duplicates,return=representation"},
      body:JSON.stringify([{registration_id:registration.id,provider:"mercadopago",provider_event_id:eventKey,event_type:"brick_payment_attempt",payload:{registration_id:registration.id}}])
    });
    if(!inserted?.length) {
      const check=await db(env,`payment_events?provider=eq.mercadopago&provider_event_id=eq.${encodeURIComponent(eventKey)}&select=registration_id&limit=1`);
      if(!check?.length||check[0].registration_id!==registration.id) throw new Error("Tentativa de pagamento duplicada ou inconsistente.");
    }
  }
  const method=String(formData.payment_method_id||"");
  const payerForm=formData.payer||{};
  const payer={email:registration.email};
  if(payerForm.identification?.type && payerForm.identification?.number) payer.identification={type:String(payerForm.identification.type),number:String(payerForm.identification.number)};
  const fullName=String(registration.responsible_name||"").trim().split(/\\s+/);
  if(fullName.length){payer.first_name=fullName.shift();if(fullName.length)payer.last_name=fullName.join(" ");}
  const body={
    transaction_amount:Number(registration.total_amount),
    description:"Retiro de Carnaval 2027 - "+registration.lodging_name,
    payment_method_id:method,
    external_reference:registration.id,
    notification_url:`${env.WORKER_BASE_URL}/api/webhooks/mercadopago?source_news=webhooks`,
    payer
  };
  if(method==="pix") {
    body.date_of_expiration=new Date(Date.now()+30*60*1000).toISOString();
  } else {
    if(!formData.token || !Number.isInteger(Number(formData.installments)) || !method) throw new Error("Dados do cartão incompletos.");
    body.token=String(formData.token);
    body.installments=Number(formData.installments);
    if(formData.issuer_id) body.issuer_id=String(formData.issuer_id);
  }
  const response=await fetch("https://api.mercadopago.com/v1/payments",{
    method:"POST",
    headers:{authorization:`Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}`,"content-type":"application/json","X-Idempotency-Key":idempotencyKey},
    body:JSON.stringify(body)
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(result.message||result.error||"Mercado Pago não conseguiu criar o pagamento.");
  await db(env,`registrations?id=eq.${registration.id}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({mercadopago_payment_id:String(result.id)})});
  return result;
}

async function createPreference(env,registration,option,total) {
  const body={
    items:[{id:option.slug,title:`Retiro de Carnaval 2027 - ${option.name}`,description:`Inscrição ${registration.id}`,quantity:1,currency_id:"BRL",unit_price:Number(total)}],
    payer:{name:registration.responsible_name,email:registration.email},
    external_reference:registration.id,
    back_urls:{success:`${env.PUBLIC_SITE_URL}/?pagamento=sucesso`,pending:`${env.PUBLIC_SITE_URL}/?pagamento=pendente`,failure:`${env.PUBLIC_SITE_URL}/?pagamento=falhou`},
    auto_return:"approved",
    notification_url:`${env.WORKER_BASE_URL}/api/webhooks/mercadopago`,
    statement_descriptor:"RETIRO CARNAVAL"
  };
  const response=await fetch("https://api.mercadopago.com/checkout/preferences",{
    method:"POST",
    headers:{authorization:`Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}`,"content-type":"application/json"},
    body:JSON.stringify(body)
  });
  const result=await response.json();
  if(!response.ok) throw new Error(`Mercado Pago ${response.status}: ${JSON.stringify(result)}`);
  return result;
}
function calculate(option,quantity,extra) {
  const unit=Number(option.unit_price),add=Number(option.extra_person_price||0);
  if(option.billing_model==="per_person"||option.billing_model==="per_unit") return unit*quantity;
  if(option.billing_model==="family_unit") return unit;
  throw new Error("Modelo de cobrança não configurado.");
}
async function requireAdmin(request,env) {
  const authorization=request.headers.get("authorization")||"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7):"";
  if(!token) return null;
  const response=await fetch(`${env.SUPABASE_URL}/auth/v1/user`,{
    headers:{apikey:SUPABASE_PUBLISHABLE_KEY,authorization:`Bearer ${token}`}
  });
  if(!response.ok) return null;
  const user=await response.json();
  if(String(user.email||"").toLowerCase()!==ADMIN_EMAIL) return null;
  return user;
}
async function adminRoute(request,env,url,origin) {
  const user=await requireAdmin(request,env);
  if(!user) return json({error:"Acesso não autorizado. Entre com a conta administrativa."},401,origin);

  if(url.pathname==="/api/admin/me"&&request.method==="GET")
    return json({user:{id:user.id,email:user.email}},200,origin);

  if(url.pathname==="/api/admin/dashboard"&&request.method==="GET") {
    const [registrations,options]=await Promise.all([
      db(env,"registrations?select=id,total_amount,payment_status,lodging_option_id,quantity,extra_people,created_at&order=created_at.desc&limit=1000"),
      db(env,"lodging_options?select=id,name,capacity,active,unit_price,extra_person_price,billing_model&order=sort_order.asc")
    ]);
    const approved=registrations.filter(r=>r.payment_status==="approved");
    const pending=registrations.filter(r=>r.payment_status==="pending");
    return json({
      totals:{registrations:registrations.length,approved:approved.length,pending:pending.length,revenue:approved.reduce((s,r)=>s+Number(r.total_amount),0),pending_amount:pending.reduce((s,r)=>s+Number(r.total_amount),0)},
      lodging:options.map(o=>({ ...o,occupied:registrations.filter(r=>r.lodging_option_id===o.id&&["approved","pending"].includes(r.payment_status)).reduce((s,r)=>s+Number(r.quantity||1)+Number(r.extra_people||0),0)}))
    },200,origin);
  }

  const emailMatch=url.pathname.match(/^\/api\/admin\/registrations\/([0-9a-f-]{36})\/send-email$/i);
  if(emailMatch&&request.method==="POST") {
    try {
      const result=await sendConfirmationEmail(env,emailMatch[1],true);
      await db(env,"registration_audit",{method:"POST",headers:{prefer:"return=minimal"},body:JSON.stringify([{registration_id:emailMatch[1],actor_email:user.email,action:"confirmation_email_manual_send",reason:"Envio manual solicitado pelo painel administrativo.",metadata:{sent:!!result.sent}}])});
      return json({ok:true,...result},200,origin);
    } catch(error) {
      await db(env,"registration_audit",{method:"POST",headers:{prefer:"return=minimal"},body:JSON.stringify([{registration_id:emailMatch[1],actor_email:user.email,action:"confirmation_email_manual_failed",reason:String(error.message||error).slice(0,500),metadata:{}}])}).catch(()=>{});
      return json({error:error.message||"Falha ao enviar e-mail."},400,origin);
    }
  }

  if(url.pathname==="/api/admin/registrations"&&request.method==="GET") {
    const rows=await db(env,"registrations?select=*,lodging_options(name,slug),registration_participants(id,full_name,whatsapp,participant_order)&order=created_at.desc&limit=1000");
    return json({registrations:rows},200,origin);
  }

  if(url.pathname==="/api/admin/payments"&&request.method==="GET") {
    const [events,registrations]=await Promise.all([
      db(env,"payment_events?select=*&order=received_at.desc&limit=500"),
      db(env,"registrations?select=id,responsible_name,email,total_amount,payment_status,mercadopago_payment_id,paid_at,created_at&order=created_at.desc&limit=500")
    ]);
    return json({events,registrations},200,origin);
  }

  if(url.pathname==="/api/admin/lodging"&&request.method==="GET") {
    const options=await db(env,"lodging_options?select=*&order=sort_order.asc");
    return json({options},200,origin);
  }

  const match=url.pathname.match(/^\/api\/admin\/lodging\/([0-9a-f-]{36})$/i);
  if(match&&request.method==="PATCH") {
    const body=await request.json();
    const allowed=["name","description","icon","unit_price","extra_person_price","billing_description","capacity","max_participants","active","sort_order"];
    const update={};
    for(const key of allowed) if(Object.prototype.hasOwnProperty.call(body,key)) update[key]=body[key];
    if(!Object.keys(update).length) return json({error:"Nenhum campo válido informado."},400,origin);
    for(const key of ["unit_price","extra_person_price"]) if(key in update&&(!Number.isFinite(Number(update[key]))||Number(update[key])<0)) return json({error:"Informe valores iguais ou maiores que zero."},400,origin);
    if("capacity" in update&&update.capacity!==null&&(!Number.isInteger(Number(update.capacity))||Number(update.capacity)<0)) return json({error:"A capacidade deve ser um número inteiro positivo ou vazia."},400,origin);
    if("active" in update&&typeof update.active!=="boolean") return json({error:"Disponibilidade inválida."},400,origin);
    update.updated_at=new Date().toISOString();
    const rows=await db(env,`lodging_options?id=eq.${match[1]}`,{method:"PATCH",headers:{prefer:"return=representation"},body:JSON.stringify(update)});
    if(!rows?.length) return json({error:"Acomodação não encontrada."},404,origin);
    return json({option:rows[0]},200,origin);
  }
  return json({error:"Rota administrativa não encontrada."},404,origin);
}

async function handle(request,env) {
  const url=new URL(request.url),origin=request.headers.get("origin")||"";
  if(request.method==="OPTIONS") {
    if(origin!==ALLOWED_ORIGIN) return new Response(null,{status:403});
    return new Response(null,{headers:headers(origin)});
  }
  if(origin&&origin!==ALLOWED_ORIGIN) return json({error:"Origem não permitida."},403,origin);
  if(url.pathname.startsWith("/api/admin/")) return adminRoute(request,env,url,origin||ALLOWED_ORIGIN);

  if(url.pathname==="/api/health"&&request.method==="GET")
    return json({ok:true,service:"retiro-carnaval-2027",database:!!env.SUPABASE_URL,payments:!!env.MERCADOPAGO_ACCESS_TOKEN,paymentBrick:!!env.MERCADOPAGO_PUBLIC_KEY},200,origin||ALLOWED_ORIGIN);

  if(url.pathname==="/api/payment-config"&&request.method==="GET") {
    if(!env.MERCADOPAGO_PUBLIC_KEY) return json({error:"Chave pública do Mercado Pago não configurada."},503,origin||ALLOWED_ORIGIN);
    return json({public_key:env.MERCADOPAGO_PUBLIC_KEY},200,origin||ALLOWED_ORIGIN);
  }

  if(url.pathname==="/api/payments"&&request.method==="POST") {
    const body=await request.json();
    const registrationId=String(body.registration_id||"");
    const rows=await db(env,`registrations?id=eq.${registrationId}&select=id,responsible_name,email,total_amount,payment_status,reservation_expires_at,lodging_options(name)`);
    const registration=rows?.[0];
    if(!registration) return json({error:"Inscrição não encontrada."},404,origin||ALLOWED_ORIGIN);
    if(registration.payment_status!=="pending") return json({error:"Esta inscrição não está aguardando pagamento."},409,origin||ALLOWED_ORIGIN);
    if(registration.reservation_expires_at && new Date(registration.reservation_expires_at)<new Date()) return json({error:"A reserva expirou. Faça uma nova inscrição."},410,origin||ALLOWED_ORIGIN);
    const formData=body.form_data||{};
    const method=String(formData.payment_method_id||"");
    if(method!=="pix" && !formData.token) return json({error:"Selecione PIX ou informe os dados do cartão."},400,origin||ALLOWED_ORIGIN);
    const result=await createPayment(env,{...registration,lodging_name:registration.lodging_options?.name||"Acomodação"},formData,String(body.idempotency_key||""),origin);
    return json({id:result.id,status:result.status,status_detail:result.status_detail,payment_method_id:result.payment_method_id,
      qr_code:result.point_of_interaction?.transaction_data?.qr_code||null,
      qr_code_base64:result.point_of_interaction?.transaction_data?.qr_code_base64||null,
      date_of_expiration:result.date_of_expiration||null},200,origin||ALLOWED_ORIGIN);
  }

  const statusMatch=url.pathname.match(/^\\/api\\/registration-status\\/([0-9a-f-]{36})$/i);
  if(statusMatch&&request.method==="GET") {
    const rows=await db(env,`registrations?id=eq.${statusMatch[1]}&select=payment_status,email_status,paid_at&limit=1`);
    if(!rows?.length) return json({error:"Inscrição não encontrada."},404,origin||ALLOWED_ORIGIN);
    return json(rows[0],200,origin||ALLOWED_ORIGIN);
  }

  if(url.pathname==="/api/lodging"&&request.method==="GET") {
    const options=await activeOptions(env);
    const enriched=await Promise.all(options.map(async o=>{
      const tier=await currentTier(env,o.id);
      return {...o,unit_price:Number(tier?.price??o.unit_price),base_unit_price:Number(o.unit_price),extra_person_price:Number(o.extra_person_price||0),current_tier:tier,price_label:o.billing_model==="per_person"?"Valor por pessoa":o.billing_model==="per_unit"?"Valor por unidade":"Valor por acomodação + adicionais"};
    }));
    return json({options:enriched},200,origin||ALLOWED_ORIGIN);
  }

  if(url.pathname==="/api/registrations"&&request.method==="POST") {
    const body=await request.json(),name=clean(body.responsible?.name),whatsapp=clean(body.responsible?.whatsapp),email=clean(body.responsible?.email);
    if(!name||!whatsapp||!email||!email.includes("@")) return json({error:"Informe nome, WhatsApp e e-mail válidos."},400,origin||ALLOWED_ORIGIN);
    const options=await activeOptions(env),option=options.find(o=>o.id===body.lodging_option_id);
    if(!option) return json({error:"Opção de hospedagem inválida ou indisponível."},400,origin||ALLOWED_ORIGIN);
    const quantity=Math.max(1,Math.min(20,Number(body.quantity)||1)),extra=Math.max(0,Math.min(19,Number(body.extra_people)||0));
    const expectedCount=option.billing_model==="family_unit"?1+extra:quantity;
    if(option.max_participants && expectedCount>Number(option.max_participants)) return json({error:`Esta acomodação comporta no máximo ${option.max_participants} pessoas.`},400,origin||ALLOWED_ORIGIN);
    const submitted=Array.isArray(body.participants)?body.participants:[];
    if(submitted.length!==expectedCount||expectedCount<1||expectedCount>20)
      return json({error:"Informe os dados individuais de todos os participantes."},400,origin||ALLOWED_ORIGIN);
    const participants=submitted.map((p,index)=>({
      full_name:clean(p?.name),
      whatsapp:clean(p?.whatsapp)
    }));
    if(participants.some(p=>p.full_name.length<3||p.full_name.split(/\s+/).length<2||p.whatsapp.replace(/\D/g,"").length<8))
      return json({error:"Cada participante precisa informar nome completo e WhatsApp válido."},400,origin||ALLOWED_ORIGIN);
    if(participants[0].full_name!==name||participants[0].whatsapp!==whatsapp)
      return json({error:"Os dados do responsável precisam corresponder ao primeiro participante."},400,origin||ALLOWED_ORIGIN);
    const tier=await currentTier(env,option.id);
    const pricedOption={...option,unit_price:Number(tier?.price??option.unit_price)};
    const total=calculate(pricedOption,quantity,extra);
    if(!Number.isFinite(total)||total<=0) return json({error:"Valor da inscrição inválido ou ainda não configurado."},400,origin||ALLOWED_ORIGIN);
    const registrationPayload={
      responsible_name:name,whatsapp,email,lodging_option_id:option.id,
      quantity:option.billing_model==="family_unit"?1:quantity,extra_people:option.billing_model==="family_unit"?extra:0,total_amount:money(total),
      price_tier_id:tier?.id||null,price_tier_name_snapshot:tier?.name||"Preço vigente",
      unit_price_snapshot:pricedOption.unit_price,extra_person_price_snapshot:Number(option.extra_person_price||0),
      pricing_snapshot:{billing_model:option.billing_model,unit_price:pricedOption.unit_price,base_unit_price:Number(option.unit_price),extra_person_price:Number(option.extra_person_price||0),fixed_room_price:option.billing_model==="family_unit",max_participants:option.max_participants||null,tier_id:tier?.id||null,tier_name:tier?.name||null}
    };
    const registrationId=await db(env,"rpc/create_registration_with_participants",{
      method:"POST",
      body:JSON.stringify({p_registration:registrationPayload,p_participants:participants.map(p=>({full_name:p.full_name,whatsapp:p.whatsapp}))})
    });
    return json({registration_id:registrationId,amount:Number(total)},200,origin||ALLOWED_ORIGIN);
  }

  if(url.pathname==="/api/webhooks/mercadopago"&&request.method==="POST")
    return handleMpWebhook(request,env,url,origin||ALLOWED_ORIGIN);
  return json({error:"Rota não encontrada."},404,origin||ALLOWED_ORIGIN);
}
export default {async fetch(request,env){try{return await handle(request,env);}catch(error){return json({error:error.message||"Erro interno."},500,request.headers.get("origin")||ALLOWED_ORIGIN);}}};
