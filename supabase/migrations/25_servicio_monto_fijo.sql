-- Servicios de monto fijo: el pago del mes se marca con un toque, sin escribir
-- el monto. Es el caso de la parte del alquiler que paga Tomas (S/873.20).
-- La parte de Renata cambia cada mes con el tipo de cambio y sigue variable.

alter table servicios add column if not exists monto_fijo boolean not null default false;

-- La columna nueva va al final: create or replace view no deja reordenar.
create or replace view v_servicios with (security_invoker = on) as
select
  s.id as servicio_id, s.nombre, s.proveedor, s.numero_suministro,
  s.monto_estimado, s.dia_vencimiento, s.aviso_dias_antes, s.orden, s.notas,
  c.id as categoria_id, c.nombre as categoria, c.emoji as categoria_emoji,
  s.responsable_id, u.nombre as responsable, u.color as responsable_color,
  p.id as pago_id, p.periodo, p.fecha_vencimiento, p.monto, p.estado,
  p.fecha_pago, p.pagado_por, p.drive_url, p.comprobante_path,
  p.consumo, p.unidad_consumo, p.confianza_ocr,
  (p.fecha_vencimiento - current_date) as dias_faltantes,
  case
    when p.estado = 'pagado'                 then 'pagado'
    when p.fecha_vencimiento <  current_date then 'vencido'
    when p.fecha_vencimiento =  current_date then 'hoy'
    else 'proximo'
  end as urgencia,
  s.monto_fijo
from servicios s
join categorias c on c.id = s.categoria_id
left join usuarios u on u.id = s.responsable_id
left join servicio_pagos p on p.servicio_id = s.id
where s.activo;

-- Los dos alquileres que quedan (los demas se desactivaron el 2026-12-29).
update servicios set monto_fijo = true
 where id = '3d0ef014-3664-45c4-9a2f-aadda5802491';  -- Alquiler Tomás
