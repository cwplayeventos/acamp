# Retiro de Carnaval 2027

Projeto independente para inscrições e pagamentos do Retiro de Carnaval.

## Definições iniciais
- Evento: Retiro de Carnaval
- Data informada: 05/02/2027 (a data final e duração precisam ser confirmadas)
- Local: Araucária/PR
- Hospedagens: Barracas, Alojamento Feminino, Alojamento Masculino e Alojamento Familiar
- Cobrança: modelo misto
- Pagamento: Mercado Pago Checkout Pro (PIX, cartão de crédito e débito, conforme habilitação da conta)

## Estrutura
- `public/`: site público estático
- `worker/`: API Cloudflare Worker
- `supabase/schema.sql`: banco exclusivo do retiro

## Configuração necessária
1. Criar um projeto Supabase separado para o retiro.
2. Executar `supabase/schema.sql` no SQL Editor.
3. Cadastrar os preços reais, regras de cobrança e capacidades em `lodging_options`.
4. Publicar `worker/` no Cloudflare Workers e configurar os secrets `SUPABASE_URL`, `SUPABASE_SECRET_KEY` e `MERCADOPAGO_ACCESS_TOKEN`.
5. Ajustar `PUBLIC_SITE_URL`, `WORKER_BASE_URL` e `API_BASE`.
6. Configurar meios de pagamento e notificações no Mercado Pago.
7. Testar em sandbox antes de liberar produção.

## Cobrança
- `per_person`: preço por pessoa multiplicado pela quantidade.
- `per_unit`: preço por unidade multiplicado pela quantidade.
- `family_unit`: preço base da acomodação + preço por pessoa adicional.

Preços e capacidades ficam zerados/não definidos intencionalmente. Não abrir inscrições até confirmar preços, lotações e regras.

## Pendências antes da produção
- Validar assinatura dos webhooks do Mercado Pago, implementar idempotência e persistência/reprocessamento dos eventos.
- Implementar reserva transacional de vagas para evitar overbooking.
- Criar painel administrativo e autenticação.
- Validar pagamentos consultando a API do Mercado Pago; retorno do navegador não comprova pagamento.
- Confirmar a disponibilidade de PIX, crédito e débito na conta e ambiente de pagamento.
- Nunca expor segredos do Supabase ou Mercado Pago no frontend.
