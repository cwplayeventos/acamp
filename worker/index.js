const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","access-control-allow-origin":"*","access-control-allow-headers":"content-type","access-control-allow-methods":"GET,POST,OPTIONS"}});
const clean=value=>String(value??"").trim().slice(0,300);
const money=n=>Number(n).toFixed(2);
async function db(env,path,init={}){
  const response=await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`,{...init,headers:{apikey:env.SUPABASE_SECRET_KEY,authorization:`Bearer ${env.SUPABASE_SECRET_KEY}`,"content-type":"application/json",...(init.headers||{})}});
  const text=await response.text();if(!response.ok)throw new Error(`Supabase ${response.status}: ${text}`);return text?JSON.parse(text):null;
}
async function activeOptions(env){return db(env,"lodging_options?select=id,slug,name,description,icon,billing_model,unit_price,extra_person_price,billing_description,capacity,active&active=eq.true&order=sort_order.asc");}
async function createPreference(env,registration,option,total){
  const body={items:[{id:option.slug,title:`Retiro de Carnaval 2027 - ${option.name}`,description:`Inscrição ${registration.id}`,quantity:1,currency_id:"BRL",unit_price:Number(total)}],payer:{name:registration.responsible_name,email:registration.email},external_reference:registration.id,back_urls:{success:`${env.PUBLIC_SITE_URL}/?pagamento=sucesso`,pending:`${env.PUBLIC_SITE_URL}/?pagamento=pendente`,failure:`${env.PUBLIC_SITE_URL}/?pagamento=falhou`},auto_return:"approved",notification_url:`${env.WORKER_BASE_URL}/api/webhooks/mercadopago`,statement_descriptor:"RETIRO CARNAVAL"};
  const response=await fetch("https://api.mercadopago.com/checkout/preferences",{method:"POST",headers:{authorization:`Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}`,"content-type":"application/json"},body:JSON.stringify(body)});
  const result=await response.json();if(!response.ok)throw new Error(`Mercado Pago ${response.status}: ${JSON.stringify(result)}`);return result;
}
function calculate(option,quantity,extra){
  const unit=Number(option.unit_price),add=Number(option.extra_person_price||0);
  if(option.billing_model==="per_person"||option.billing_model==="per_unit")return unit*quantity;
  if(option.billing_model==="family_unit")return unit+add*extra;
  throw new Error("Modelo de cobrança não configurado.");
}
async function handle(request,env){
  const url=new URL(request.url);
  if(request.method==="OPTIONS")return new Response(null,{headers:{"access-control-allow-origin":"*","access-control-allow-headers":"content-type","access-control-allow-methods":"GET,POST,OPTIONS"}});
  if(url.pathname==="/api/health")return json({ok:true,service:"retiro-carnaval-2027",database:!!env.SUPABASE_URL,payments:!!env.MERCADOPAGO_ACCESS_TOKEN});
  if(url.pathname==="/api/lodging"&&request.method==="GET"){
    const options=await activeOptions(env);return json({options:options.map(o=>({...o,unit_price:Number(o.unit_price),extra_person_price:Number(o.extra_person_price||0),price_label:o.billing_model==="per_person"?"Valor por pessoa":o.billing_model==="per_unit"?"Valor por unidade":"Valor por acomodação + adicionais"}))});
  }
  if(url.pathname==="/api/registrations"&&request.method==="POST"){
    const body=await request.json(),name=clean(body.responsible?.name),whatsapp=clean(body.responsible?.whatsapp),email=clean(body.responsible?.email);
    if(!name||!whatsapp||!email||!email.includes("@"))return json({error:"Informe nome, WhatsApp e e-mail válidos."},400);
    const options=await activeOptions(env),option=options.find(o=>o.id===body.lodging_option_id);
    if(!option)return json({error:"Opção de hospedagem inválida ou indisponível."},400);
    const quantity=Math.max(1,Math.min(20,Number(body.quantity)||1)),extra=Math.max(0,Math.min(19,Number(body.extra_people)||0)),total=calculate(option,quantity,extra);
    if(!Number.isFinite(total)||total<=0)return json({error:"Valor da inscrição inválido."},400);
    const rows=await db(env,"registrations",{method:"POST",headers:{prefer:"return=representation"},body:JSON.stringify([{responsible_name:name,whatsapp,email,lodging_option_id:option.id,quantity,extra_people:extra,total_amount:money(total),payment_status:"pending"}])});
    const registration=rows[0],preference=await createPreference(env,registration,option,total);
    await db(env,`registrations?id=eq.${registration.id}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({mercadopago_preference_id:preference.id})});
    return json({registration_id:registration.id,checkout_url:preference.init_point});
  }
  if(url.pathname==="/api/webhooks/mercadopago"&&request.method==="POST"){
    // Esqueleto inicial: concluir validação de assinatura, idempotência e persistência de eventos antes da produção.
    const body=await request.json().catch(()=>({})),paymentId=body?.data?.id;
    if(paymentId){
      const response=await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,{headers:{authorization:`Bearer ${env.MERCADOPAGO_ACCESS_TOKEN}`}}),payment=await response.json();
      if(response.ok&&payment.external_reference){
        const status=payment.status==="approved"?"approved":payment.status==="rejected"?"rejected":payment.status==="cancelled"?"cancelled":"pending";
        await db(env,`registrations?id=eq.${encodeURIComponent(payment.external_reference)}`,{method:"PATCH",headers:{prefer:"return=minimal"},body:JSON.stringify({payment_status:status,mercadopago_payment_id:String(payment.id),paid_at:status==="approved"?new Date().toISOString():null})});
      }
    }
    return json({received:true});
  }
  return json({error:"Rota não encontrada."},404);
}
export default{async fetch(request,env){try{return await handle(request,env);}catch(error){return json({error:error.message||"Erro interno."},500);}}};