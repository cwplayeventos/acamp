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
  return db(env,"lodging_options?select=id,slug,name,description,icon,billing_model,unit_price,extra_person_price,billing_description,capacity,active&active=eq.true&order=sort_order.asc");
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
  if(option.billing_model==="family_unit") return unit+add*extra;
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
    const allowed=["name","description","icon","unit_price","extra_person_price","billing_description","capacity","active","sort_order"];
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
    return json({ok:true,service:"retiro-carnaval-2027",database:!!env.SUPABASE_URL,payments:!!env.MERCADOPAGO_ACCESS_TOKEN},200,origin||ALLOWED_ORIGIN);

  if(url.pathname==="/api/lodging"&&request.method==="GET") {
    const options=await activeOptions(env);
    return json({options:options.map(o=>({...o,unit_price:Number(o.unit_price),extra_person_price:Number(o.extra_person_price||0),price_label:o.billing_model==="per_person"?"Valor por pessoa":o.billing_model==="per_unit"?"Valor por unidade":"Valor por acomodação + adicionais"}))},200,origin||ALLOWED_ORIGIN);
  }

  if(url.pathname==="/api/registrations"&&request.method==="POST") {
    const body=await request.json(),name=clean(body.responsible?.name),whatsapp=clean(body.responsible?.whatsapp),email=clean(body.responsible?.email);
    if(!name||!whatsapp||!email||!email.includes("@")) return json({error:"Informe nome, WhatsApp e e-mail válidos."},400,origin||ALLOWED_ORIGIN);
    const options=await activeOptions(env),option=options.find(o=>o.id===body.lodging_option_id);
    if(!option) return json({error:"Opção de hospedagem inválida ou indisponível."},400,origin||ALLOWED_ORIGIN);
    const quantity=Math.max(1,Math.min(20,Number(body.quantity)||1)),extra=Math.max(0,Math.min(19,Number(body.extra_people)||0));
    const expectedCount=option.billing_model==="family_unit"?1+extra:quantity;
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
    const total=calculate(option,quantity,extra);
    if(!Number.isFinite(total)||total<=0) return json({error:"Valor da inscrição inválido."},400,origin||ALLOWED_ORIGIN);
    const registrationPayload={
      responsible_name:name,whatsapp,email,lodging_option_id:option.id,
      quantity,extra_people:extra,total_amount:money(total),
      pricing_snapshot:{billing_model:option.billing_model,unit_price:Number(option.unit_price),extra_person_price:Number(option.extra_person_price||0)}
    };
    const registrationId=await db(env,"rpc/create_registration_with_participants",{
      method:"POST",
      body:JSON.stringify({p_registration:registrationPayload,p_participants:participants.map(p=>({full_name:p.full_name,whatsapp:p.whatsapp}))})
    });
    const registration={id:registrationId,responsible_name:name,email};
    const preference=await createPreference(env,registration,option,total);
    await db(env,`registrations?id=eq.${registrationId}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({mercadopago_preference_id:preference.id})});
    return json({registration_id:registrationId,checkout_url:preference.init_point},200,origin||ALLOWED_ORIGIN);
  }

  if(url.pathname==="/api/webhooks/mercadopago"&&request.method==="POST") {
    // Integração ainda não está liberada: validar assinatura e idempotência antes de produção.
    return json({error:"Webhook ainda não habilitado."},503,origin||ALLOWED_ORIGIN);
  }
  return json({error:"Rota não encontrada."},404,origin||ALLOWED_ORIGIN);
}
export default {async fetch(request,env){try{return await handle(request,env);}catch(error){return json({error:error.message||"Erro interno."},500,request.headers.get("origin")||ALLOWED_ORIGIN);}}};
