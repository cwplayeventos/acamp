const API_BASE = window.RETREAT_API_URL || "https://acamp.cwplayeventos.workers.dev/api";
const state = { options: [] };
const money = value => Number(value || 0).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const $ = selector => document.querySelector(selector);
async function loadOptions(){
  const response = await fetch(`${API_BASE}/lodging`);
  if(!response.ok) throw new Error("Não foi possível carregar as opções de hospedagem.");
  const data = await response.json(); state.options = data.options || [];
  $("#lodging").innerHTML = `<option value="">Selecione uma opção</option>` + state.options.map(o=>`<option value="${o.id}">${escapeHtml(o.name)}</option>`).join("");
  $("#lodgingCards").innerHTML = state.options.map(o=>`<article class="lodging-card"><div><div class="symbol">${escapeHtml(o.icon||"⌂")}</div><h3>${escapeHtml(o.name)}</h3><p>${escapeHtml(o.description||"")}</p></div><div class="price">${money(o.unit_price)} ${o.billing_model==="family_unit"?"por quarto":"por pessoa"}</div></article>`).join("");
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
$("#registrationForm").addEventListener("submit",async event=>{
  event.preventDefault();const button=$("#submit"),message=$("#message"),option=state.options.find(o=>o.id===$("#lodging").value);
  if(!option){message.textContent="Selecione uma modalidade de hospedagem.";return;}
  button.disabled=true;button.textContent="PREPARANDO PAGAMENTO...";message.textContent="";
  const responsible={name:$('[name="responsibleName"]').value.trim(),whatsapp:$('[name="whatsapp"]').value.trim(),email:$('[name="email"]').value.trim()};
  const additional=[...document.querySelectorAll("[data-participant-name]")].map((input,i)=>({
    name:input.value.trim(),
    whatsapp:document.querySelectorAll("[data-participant-whatsapp]")[i].value.trim()
  }));
  const participants=[{name:responsible.name,whatsapp:responsible.whatsapp},...additional];
  if(participants.length!==participantCount()||participants.some(p=>p.name.length<3||p.whatsapp.replace(/\D/g,"").length<8)){
    message.textContent="Informe nome completo e WhatsApp válido de todos os participantes.";button.disabled=false;button.innerHTML='CONTINUAR PARA PAGAMENTO <span>→</span>';return;
  }
  const payload={responsible,participants,lodging_option_id:option.id,quantity:option.billing_model==="family_unit"?1:participants.length,extra_people:option.billing_model==="family_unit"?additional.length:0};
  try{
    const response=await fetch(`${API_BASE}/registrations`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||"Não foi possível iniciar o pagamento.");
    if(!data.checkout_url)throw new Error("O Mercado Pago não retornou o endereço de pagamento.");
    window.location.href=data.checkout_url;
  }catch(error){message.textContent=error.message;button.disabled=false;button.innerHTML='CONTINUAR PARA PAGAMENTO <span>→</span>';}
});
loadOptions().catch(error=>{$("#lodgingCards").innerHTML=`<p class="muted">${escapeHtml(error.message)}</p>`;$("#pricingHint").textContent="A configuração do servidor ainda não foi concluída.";});