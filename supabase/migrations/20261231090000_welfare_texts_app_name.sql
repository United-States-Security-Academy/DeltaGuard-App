-- The welfare alert text message and the welfare phone call name the app
-- (DeltaGuard). Only the wording changes: each function is re-created from its
-- current definition, so its logic, owner and grants stay as they are.

do $$
declare
  v_def text;
  v_new text;
  v_fn record;
begin
  for v_fn in
    select * from (values
      ('welfare_escalate', 'DELTACON WELFARE ALERT: ', 'DELTAGUARD WELFARE ALERT: '),
      ('welfare_run_escalation', 'Deltacon welfare check, ', 'DeltaGuard welfare check, ')
    ) as t (name, old_text, new_text)
  loop
    select pg_get_functiondef(p.oid) into strict v_def
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = v_fn.name;
    v_new := replace(v_def, v_fn.old_text, v_fn.new_text);
    if v_new = v_def then
      raise exception 'Wording not found in %', v_fn.name;
    end if;
    execute v_new;
  end loop;
end;
$$;
