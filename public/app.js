const API_BASE = window.RETREAT_API_URL || "https://acamp.cwplayeventos.workers.dev/api";
const state = { options: [], registrationId: null, amount: 0, brickController: null, pollTimer: null, paymentIdempotencyKey: null };
const money = value => Number(value || 0).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const $ = selector => document.querySelector(selector);
async function loadOptions(){
  const response = await fetch(`${API_BASE}/lodging`);
  if(!response.ok) throw new Error("Não foi possível carregar as opções de hospedagem.");
  const data = await response.json(); state.options = data.options || [];
  $("#lodging").innerHTML = `<option value="">Selecione uma opção</option>` + state.options.map(o=>`<option value="${o.id}">${escapeHtml(o.name)}</option>`).join("");
  $("#lodgingCards").innerHTML = state.options.map(o=>`<article class="lodging-card"><div><h3>${escapeHtml(o.name)}</h3><p>${escapeHtml(o.description||"")}</p></div><div class="price">${money(o.unit_price)} ${o.billing_model==="family_unit"?"por quarto":"por pessoa"}</div></article>`).join("");
  updatePricing();
}
function escapeHtml(value){return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function calculatePreview(){
  const option=state.options.find(o=>o.id===$("#lodging").value);
  if(!option)return{total:0,detail:"Aguardando seleção",hint:"Selecione uma hospedagem para visualizar as regras de cobrança."};
  const qty=Math.max(1,Math.min(20,Number($("#quantity").value)||1)),extra=Math.max(0,Math.min(19,Number($("#extraPeople").value)||0));
  let total=0,detail="";
  if(option.billing_model==="per_person"||option.billing_model==="per_unit"){total=option.unit_price*qty;detail=`${qty} × ${money(option.unit_price)}`;}
  else{total=option.unit_price;detail=`Valor fechado do quarto: ${money(option.unit_price)} (até ${option.max_participants||"—"} pessoas)`;}
  return{total,detail,hint:option.billing_description||"O valor final será validado pelo servidor antes do pagamento."};
}
function participantCount(){
  const option=state.options.find(o=>o.id===$("#lodging").value);
  if(!option)return 1;
  return option.billing_model==="family_unit"
    ? 1+Math.max(0,Math.min((Number(option.max_participants)||20)-1,Number($("#extraPeople").value)||0))
    : Math.max(1,Math.min(20,Number($("#quantity").value)||1));
}
function renderParticipantFields(){
  const count=participantCount(),section=$("#additionalParticipants"),container=$("#participantFields");
  const previous=[...container.querySelectorAll(".participant-card")].map(card=>({
    name:card.querySelector("[data-participant-name]")?.value||"",
    whatsapp:card.querySelector("[data-participant-whatsapp]")?.value||""
  }));
  section.classList.toggle("hidden",count<=1);
  container.innerHTML=Array.from({length:Math.max(0,count-1)},(_,i)=>`
    <article class="participant-card">
      <h4>Participante ${i+2}</h4>
      <label>Nome completo<input name="participantName" data-participant-name type="text" required minlength="3" maxlength="120" autocomplete="off" placeholder="Nome completo" value="${escapeHtml(previous[i]?.name||"")}"></label>
      <label>WhatsApp<input name="participantWhatsapp" data-participant-whatsapp type="tel" required minlength="8" maxlength="30" autocomplete="off" placeholder="(41) 99999-9999" value="${escapeHtml(previous[i]?.whatsapp||"")}"></label>
    </article>`).join("");
}
function updatePricing(){
  const option=state.options.find(o=>o.id===$("#lodging").value);
  $("#extraLabel").classList.toggle("hidden",!option||option.billing_model!=="family_unit");
  if(option?.billing_model==="family_unit") $("#extraPeople").max=String(Math.max(0,(Number(option.max_participants)||20)-1));
  else $("#extraPeople").removeAttribute("max");
  $("#quantityLabel").classList.toggle("hidden",!!option&&option.billing_model==="family_unit");
  const r=calculatePreview();$("#total").textContent=money(r.total);$("#priceBreakdown").textContent=r.detail;$("#pricingHint").textContent=r.hint;
  renderParticipantFields();
}
$("#lodging").addEventListener("change",updatePricing);$("#quantity").addEventListener("input",updatePricing);$("#extraPeople").addEventListener("input",updatePricing);
async function generatePix(registrationId){
  const idempotencyKey=crypto.randomUUID();
  const response=await fetch(`${API_BASE}/payments`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({registration_id:registrationId,form_data:{payment_method_id:"pix"},idempotency_key:idempotencyKey})});
  const result=await response.json();
  if(!response.ok) throw new Error(result.error||"Não foi possível gerar o PIX.");
  if(!result.qr_code) throw new Error("O Mercado Pago não retornou o QR Code PIX.");
  $("#pixQrImage").src=result.qr_code_base64?`data:image/png;base64,${result.qr_code_base64}`:"";
  $("#pixCopyCode").value=result.qr_code;
  $("#pixExpiration").textContent=result.date_of_expiration?`Válido até ${new Date(result.date_of_expiration).toLocaleString("pt-BR")}.`:"";
  $("#pixResult").classList.remove("hidden");
  $("#paymentResult").textContent="PIX gerado automaticamente. Você também pode pagar com cartão abaixo.";
  startPaymentPolling(registrationId);
}
async function loadPaymentBrick(registrationId,amount,email){
  const [configResponse]=await Promise.all([fetch(`${API_BASE}/payment-config`)]);
  const config=await configResponse.json();
  if(!configResponse.ok||!config.public_key) throw new Error(config.error||"Chave pública do Mercado Pago indisponível.");
  if(!window.MercadoPago) throw new Error("Biblioteca do Mercado Pago não carregou. Atualize a página.");
  const mp=new MercadoPago(config.public_key,{locale:"pt-BR"});
  const bricksBuilder=mp.bricks();
  if(state.brickController){try{await state.brickController.unmount();}catch(e){}}
  $("#paymentBrick_container").innerHTML="";
  state.brickController=await bricksBuilder.create("payment","paymentBrick_container",{
    initialization:{amount:Number(amount),payer:{email}},
    customization:{paymentMethods:{creditCard:"all",bankTransfer:[]}},
    callbacks:{
      onReady:()=>{$("#paymentResult").textContent="PIX disponível acima. Se preferir, pague com cartão abaixo.";},
      onError:(error)=>{console.error("Payment Brick:",error);$("#paymentResult").textContent="Não foi possível carregar o formulário de pagamento. Atualize a página e tente novamente.";},
      onSubmit:async({formData})=>{
        const idempotencyKey=state.paymentIdempotencyKey||(state.paymentIdempotencyKey=crypto.randomUUID());
        const response=await fetch(`${API_BASE}/payments`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({registration_id:registrationId,form_data:formData,idempotency_key:idempotencyKey})});
        const result=await response.json();
        if(!response.ok){state.paymentIdempotencyKey=null;throw new Error(result.error||"Não foi possível processar o pagamento.");}
        state.paymentIdempotencyKey=null;
        if(result.qr_code){
          $("#pixQrImage").src=result.qr_code_base64?`data:image/png;base64,${result.qr_code_base64}`:"";
          $("#pixCopyCode").value=result.qr_code;
          $("#pixExpiration").textContent=result.date_of_expiration?`Válido até ${new Date(result.date_of_expiration).toLocaleString("pt-BR")}.`:"";
          $("#pixResult").classList.remove("hidden");
          $("#paymentResult").textContent="PIX gerado. Aguardando confirmação do pagamento.";
        }else{
          $("#paymentResult").textContent=result.status==="approved"?"Pagamento aprovado! Estamos confirmando sua inscrição.":result.status==="rejected"?"Pagamento não aprovado. Confira os dados ou tente outro cartão.":`Pagamento recebido pelo Mercado Pago: ${result.status_detail||result.status}. Aguardando confirmação.`;
        }
        startPaymentPolling(registrationId);
        return result;
      }
    }
  });
}
function startPaymentPolling(registrationId){
  if(state.pollTimer) clearInterval(state.pollTimer);
  let attempts=0;
  state.pollTimer=setInterval(async()=>{
    attempts++;
    try{
      const response=await fetch(`${API_BASE}/registration-status/${registrationId}`);
      if(!response.ok) return;
      const status=await response.json();
      if(status.payment_status==="approved"){
        clearInterval(state.pollTimer);state.pollTimer=null;
        $("#paymentResult").classList.add("payment-success");$("#paymentResult").innerHTML='<span class="success-mark" aria-hidden="true">✓</span><div><strong>PAGAMENTO CONFIRMADO!</strong><p>Sua inscrição está garantida.</p><small>A confirmação por e-mail será enviada assim que o serviço for normalizado.</small></div>';
      }else if(["rejected","cancelled","refunded"].includes(status.payment_status)){
        clearInterval(state.pollTimer);state.pollTimer=null;
        $("#paymentResult").textContent="O pagamento não foi concluído. Entre em contato com a organização se precisar de ajuda.";
      }
    }catch(e){}
    if(attempts>=36){clearInterval(state.pollTimer);state.pollTimer=null;}
  },5000);
}
$("#copyPixCode").addEventListener("click",async()=>{
  try{await navigator.clipboard.writeText($("#pixCopyCode").value);$("#copyPixCode").textContent="CÓDIGO COPIADO!";}
  catch(e){$("#pixCopyCode").select();document.execCommand("copy");$("#copyPixCode").textContent="CÓDIGO COPIADO!";}
});
$("#registrationForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const button=$("#submit"),message=$("#message"),option=state.options.find(o=>o.id===$("#lodging").value);
  if(state.registrationId){$("#paymentSection").scrollIntoView({behavior:"smooth"});return;}
  if(!option){message.textContent="Selecione uma modalidade de hospedagem.";return;}
  button.disabled=true;button.textContent="PREPARANDO INSCRIÇÃO...";message.textContent="";
  const responsible={name:$('[name="responsibleName"]').value.trim(),whatsapp:$('[name="whatsapp"]').value.trim(),email:$('[name="email"]').value.trim()};
  const additional=[...document.querySelectorAll("[data-participant-name]")].map((input,i)=>({name:input.value.trim(),whatsapp:document.querySelectorAll("[data-participant-whatsapp]")[i].value.trim()}));
  const participants=[{name:responsible.name,whatsapp:responsible.whatsapp},...additional];
  if(participants.length!==participantCount()||participants.some(p=>p.name.length<3||p.whatsapp.replace(/\D/g,"").length<8)){
    message.textContent="Informe nome completo e WhatsApp válido de todos os participantes.";button.disabled=false;button.innerHTML='CONTINUAR PARA PAGAMENTO <span>→</span>';return;
  }
  const payload={responsible,participants,lodging_option_id:option.id,quantity:option.billing_model==="family_unit"?1:participants.length,extra_people:option.billing_model==="family_unit"?additional.length:0};
  try{
    const response=await fetch(`${API_BASE}/registrations`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||"Não foi possível criar a inscrição.");
    state.registrationId=data.registration_id;state.amount=Number(data.amount);
    $("#paymentSection").classList.remove("hidden");
    $("#paymentSection").scrollIntoView({behavior:"smooth",block:"start"});
    try{await generatePix(state.registrationId);}catch(pixError){$("#paymentResult").textContent=pixError.message+" Você ainda pode tentar pagar com cartão abaixo.";}
    await loadPaymentBrick(state.registrationId,state.amount,responsible.email);
    button.textContent="INSCRIÇÃO CRIADA";button.onclick=null;
    message.textContent="Seus dados foram registrados. Conclua o pagamento abaixo para confirmar sua vaga.";
  }catch(error){
    message.textContent=error.message;
    if(state.registrationId){
      $("#paymentSection").classList.remove("hidden");
      button.disabled=false;button.textContent="TENTAR CARREGAR PAGAMENTO";
      button.onclick=async(e)=>{e.preventDefault();button.disabled=true;try{await loadPaymentBrick(state.registrationId,state.amount,responsible.email);}catch(err){message.textContent=err.message;}finally{button.disabled=false;}};
    }else{
      button.disabled=false;button.innerHTML='CONTINUAR PARA PAGAMENTO <span>→</span>';
    }
  }
});
loadOptions().catch(error=>{$("#lodgingCards").innerHTML=`<p class="muted">${escapeHtml(error.message)}</p>`;$("#pricingHint").textContent="A configuração do servidor ainda não foi concluída.";});