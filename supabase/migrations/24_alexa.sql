-- La skill de Alexa "la nutria".
--
-- alexa_skill_id: la unica skill a la que la funcion "alexa" le responde. Queda
-- vacia hasta crear la skill; mientras tanto cada pedido se anota en
-- alexa_registro con su applicationId, para habilitar la correcta.
--
-- El registro guarda solo de que skill vino y que se pidio. Nunca lo que se
-- dijo ni quien.

alter table configuracion add column if not exists alexa_skill_id text;

create table if not exists alexa_registro (
  id             bigint generated always as identity primary key,
  recibido       timestamptz not null default now(),
  application_id text,
  tipo           text,
  intencion      text,
  aceptado       boolean not null
);
alter table alexa_registro enable row level security;

-- Token de pruebas internas (reemplaza la firma de Amazon solo para probar
-- desde la base). Generado aqui; nunca sale de Vault.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'alexa_prueba_token')
where not exists (select 1 from vault.secrets where name = 'alexa_prueba_token');
