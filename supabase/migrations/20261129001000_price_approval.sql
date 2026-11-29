-- Price decisions live on the server and are immutable through ordinary part edits.
create or replace function public.warehouse_apply(expected bigint, operation text, target text, payload jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  state public.warehouse_catalog%rowtype;
  profile jsonb := public.warehouse_profile();
  actor jsonb;
  part_id text;
  incoming jsonb;
  previous jsonb;
  decision jsonb;
  history jsonb;
  discount jsonb;
  discount_history jsonb;
  active_price numeric;
  action text;
  reason text;
  proposed numeric;
begin
  if profile is null then raise insufficient_privilege; end if;
  actor := jsonb_build_object('id', profile->>'id', 'username', profile->>'username');
  select * into state from public.warehouse_catalog where singleton for update;
  if state.revision is distinct from expected then
    raise sqlstate '40001' using message = 'Данные изменились. Обновите склад и повторите действие.';
  end if;

  case operation
    when 'put' then
      if jsonb_typeof(payload) is distinct from 'object' then raise data_exception; end if;
      case target
        when 'parts' then
          for part_id, incoming in select key, value from jsonb_each(payload) loop
            if incoming->>'id' is distinct from part_id then raise data_exception; end if;
            if jsonb_typeof(incoming->'price') is distinct from 'number'
               or (incoming->>'price')::numeric not between 0 and 999999999
               or scale((incoming->>'price')::numeric) > 2 then
              raise exception 'Укажите корректную цену.';
            end if;
            previous := state.parts->part_id;
            if incoming->>'status' = 'Продана'
               and (previous->>'status') is distinct from 'Продана'
               and jsonb_typeof(incoming->'sale') is distinct from 'object' then
              raise exception 'Для смены статуса оформите продажу.';
            end if;
            decision := previous->'priceReview';
            history := coalesce(previous->'priceHistory', '[]'::jsonb);
            if (previous->'price') is distinct from (incoming->'price') then
              if decision->>'status' = 'approved' then
                raise exception 'Для изменения согласованной цены создайте заявку на снижение.';
              elsif decision->>'status' = 'pending' and (incoming->>'price')::numeric > 0 then
                decision := jsonb_build_object('status', 'pending', 'amount', incoming->'price',
                  'submittedBy', actor, 'submittedAt', now());
              else
                decision := null;
              end if;
            end if;
            if jsonb_typeof(incoming->'sale') = 'object'
               and (incoming->'sale') is distinct from (previous->'sale')
               and (decision->>'status' is distinct from 'approved'
                    or decision->'amount' is distinct from incoming->'price') then
              raise exception 'Продажу можно записать только после согласования цены.';
            end if;
            if jsonb_typeof(incoming->'sale') = 'object'
               and (incoming->'sale') is distinct from (previous->'sale') then
              if jsonb_typeof(incoming->'sale'->'price') is distinct from 'number'
                 or (incoming->'sale'->>'price')::numeric < (incoming->>'price')::numeric then
                raise exception 'Для продажи дешевле согласованной цены сначала согласуйте снижение.';
              end if;
            end if;
            if jsonb_typeof(incoming->'sale') = 'object'
               and (previous->'price') is distinct from (incoming->'price') then
              raise exception 'Нельзя менять цену проданной детали.';
            end if;
            discount := previous->'discountReview';
            discount_history := coalesce(previous->'discountHistory', '[]'::jsonb);
            if discount->>'status' = 'pending' and incoming->>'status' = 'Продана' then
              discount := discount || jsonb_build_object('status','closed','decidedAt',now(),
                'decidedBy',actor,'decisionComment','Деталь продана по действующей цене.');
              discount_history := discount_history || jsonb_build_array(discount);
            end if;
            incoming := (incoming - 'priceReview' - 'priceHistory' - 'createdBy' - 'discountReview' - 'discountHistory')
              || jsonb_build_object('createdBy', coalesce(nullif(previous->'createdBy', 'null'::jsonb), actor),
                'priceReview', decision, 'priceHistory', history,
                'discountReview', discount, 'discountHistory', discount_history);
            state.parts := jsonb_set(state.parts, array[part_id], incoming, true);
          end loop;
        when 'donors' then state.donors := state.donors || payload;
        else raise data_exception;
      end case;
    when 'review' then
      if target is distinct from 'parts' or jsonb_typeof(payload) is distinct from 'object' then raise data_exception; end if;
      part_id := payload->>'id';
      previous := state.parts->part_id;
      if previous is null then raise no_data_found; end if;
      if previous->>'status' = 'Продана' then raise exception 'Деталь уже продана.'; end if;
      action := payload->>'action';
      decision := previous->'priceReview';
      history := coalesce(previous->'priceHistory', '[]'::jsonb);
      discount := previous->'discountReview';
      discount_history := coalesce(previous->'discountHistory', '[]'::jsonb);
      if action = 'submit' then
        if decision->>'status' in ('pending', 'approved') then raise exception 'Цена уже отправлена или согласована.'; end if;
        if jsonb_typeof(previous->'price') is distinct from 'number'
           or (previous->>'price')::numeric <= 0 then raise exception 'Укажите цену больше нуля.'; end if;
        decision := jsonb_build_object('status', 'pending', 'amount', previous->'price',
          'submittedBy', actor, 'submittedAt', now());
      elsif action in ('approve', 'reject') then
        if profile->>'role' is distinct from 'admin' then raise insufficient_privilege; end if;
        if decision->>'status' is distinct from 'pending' or decision->'amount' is distinct from previous->'price' then
          raise exception 'Эта цена больше не ожидает решения.';
        end if;
        reason := nullif(btrim(payload->>'reason'), '');
        if action = 'reject' and (reason is null or length(reason) > 500) then
          raise exception 'Укажите причину возврата до 500 знаков.';
        end if;
        if action = 'reject' and jsonb_typeof(payload->'proposed') = 'number' then
          proposed := (payload->>'proposed')::numeric;
          if proposed <= 0 or proposed > 999999999 or scale(proposed) > 2 then
            raise exception 'Укажите корректную предлагаемую цену.';
          end if;
        end if;
        decision := decision || jsonb_build_object(
          'status', case action when 'approve' then 'approved' else 'rejected' end,
          'decidedBy', actor, 'decidedAt', now(), 'reason', reason, 'proposed', proposed);
        history := history || jsonb_build_array(decision);
      elsif action in ('discount-submit', 'discount-approve', 'discount-reject') then
        if decision->>'status' is distinct from 'approved' or decision->'amount' is distinct from previous->'price' then
          raise exception 'Сначала согласуйте основную цену.';
        end if;
        active_price := (previous->>'price')::numeric;
        if action = 'discount-submit' then
          if discount->>'status' = 'pending' then raise exception 'Заявка на снижение уже отправлена.'; end if;
          if jsonb_typeof(payload->'proposed') is distinct from 'number' then raise exception 'Укажите новую сумму.'; end if;
          proposed := (payload->>'proposed')::numeric;
          reason := nullif(btrim(payload->>'reason'), '');
          if proposed <= 0 or proposed >= active_price or scale(proposed) > 2 then raise exception 'Новая цена должна быть ниже действующей и больше нуля.'; end if;
          if reason is null or length(reason) > 500 then raise exception 'Опишите причину снижения до 500 знаков.'; end if;
          discount := jsonb_build_object('status','pending','from',active_price,'proposed',proposed,
            'submittedBy',actor,'submittedAt',now(),'reason',reason);
        else
          if profile->>'role' is distinct from 'admin' then raise insufficient_privilege; end if;
          if discount->>'status' is distinct from 'pending' or (discount->>'from')::numeric is distinct from active_price then
            raise exception 'Эта заявка больше не ожидает решения.';
          end if;
          reason := nullif(btrim(payload->>'reason'), '');
          if action = 'discount-reject' and (reason is null or length(reason) > 500) then
            raise exception 'Укажите причину отказа до 500 знаков.';
          end if;
          discount := discount || jsonb_build_object('status',case action when 'discount-approve' then 'approved' else 'rejected' end,
            'decidedBy',actor,'decidedAt',now(),'decisionComment',reason);
          discount_history := discount_history || jsonb_build_array(discount);
          if action = 'discount-approve' then
            previous := jsonb_set(previous,'{price}',discount->'proposed',false);
            decision := jsonb_build_object('status','approved','amount',discount->'proposed','submittedBy',discount->'submittedBy',
              'submittedAt',discount->'submittedAt','decidedAt',now(),'decidedBy',actor);
            history := history || jsonb_build_array(decision);
          end if;
        end if;
      else raise data_exception;
      end if;
      state.parts := jsonb_set(state.parts, array[part_id],
        previous || jsonb_build_object('priceReview', decision, 'priceHistory', history,
          'discountReview',discount,'discountHistory',discount_history), false);
    when 'remove' then
      if target is distinct from 'parts' or jsonb_typeof(payload) is distinct from 'string' then raise data_exception; end if;
      state.parts := state.parts - (payload #>> '{}');
    when 'restore' then
      if profile->>'role' is distinct from 'admin' then raise insufficient_privilege; end if;
      if jsonb_typeof(payload->'parts') is distinct from 'object'
         or jsonb_typeof(payload->'donors') is distinct from 'object' then raise data_exception; end if;
      -- A file cannot grant approval. Preserve decisions already recorded in this warehouse.
      select coalesce(jsonb_object_agg(restored.key, (restored.value - 'priceReview' - 'priceHistory' - 'createdBy' - 'discountReview' - 'discountHistory')
        || jsonb_build_object('createdBy', state.parts->restored.key->'createdBy',
          'priceHistory', coalesce(state.parts->restored.key->'priceHistory', '[]'::jsonb),
          'discountHistory', coalesce(state.parts->restored.key->'discountHistory', '[]'::jsonb),
          'discountReview', case when state.parts->restored.key->'price' = restored.value->'price'
                                 then state.parts->restored.key->'discountReview' end,
          'priceReview', case when state.parts->restored.key->'price' = restored.value->'price'
                             then state.parts->restored.key->'priceReview' end)), '{}'::jsonb)
        into state.parts from jsonb_each(payload->'parts') as restored;
      state.donors := payload->'donors';
    else raise data_exception;
  end case;

  update public.warehouse_catalog set parts = state.parts, donors = state.donors,
    revision = revision + 1 where singleton returning revision into state.revision;
  return state.revision;
end;
$$;
