// formation-lead — enregistre un prospect du site Formation Vente dans Pilote 360
//
// verify_jwt = false : appelée par le formulaire public du site, sans session.
//
// Garde aussi la preuve de la commande en ligne : version des CGV acceptées
// et demande expresse (ou non) de commencer avant la fin du délai de
// rétractation de 14 jours (article L. 221-25 du Code de la consommation).
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

const ALLOWED_SLUGS = ["decouverte", "seance-unique", "pack-3-seances"];

/**
 * Téléphone facultatif : on garde les chiffres, l'espace et les signes qu'un
 * numéro peut légitimement porter, et on refuse silencieusement le reste
 * plutôt que de rejeter l'inscription pour un champ qui n'était pas requis.
 */
function cleanPhone(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (!/^[\d\s+().-]{6,25}$/.test(value)) return null;
  return value.slice(0, 25);
}

/** Version des CGV envoyée par la page, ex. « 2026-12-30 ». */
function cleanVersion(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: { ...cors, "Content-Type": "application/json" } });
  }
  try {
    const { first_name, email, product_slug, format_pref, phone, cgv_version, debut_anticipe } = await req.json();
    const cleanEmail = String(email ?? "").trim().toLowerCase();
    const cleanName = String(first_name ?? "").trim().slice(0, 100);
    const slug = ALLOWED_SLUGS.includes(product_slug) ? product_slug : null;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail) || !cleanName || !slug) {
      return new Response(JSON.stringify({ error: "invalid_input" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const fmt = format_pref === "presentiel" ? "Présentiel (Mornant)" : "Visio";
    const tel = cleanPhone(phone);
    const cgv = cleanVersion(cgv_version);
    // Seul un vrai « true » vaut demande expresse : absent ou autre = non.
    const anticipe = debut_anticipe === true;

    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { data: act, error: actErr } = await db.from("activities").select("id").eq("code", "formation_vente").single();
    if (actErr || !act) throw new Error("activity_not_found");
    // system_events.activity_id référence agenda_activities (pas activities)
    const { data: agendaAct } = await db.from("agenda_activities").select("id").eq("name", "Formation Vente").maybeSingle();

    const debutTexte = anticipe
      ? "début avant 14 jours DEMANDÉ (perte du droit de rétractation reconnue après exécution complète)"
      : "début avant 14 jours NON demandé (séance à fixer après le délai de rétractation)";
    const consentNote =
      `Réservation site formation : ${new Date().toISOString()} — ` +
      `CGV acceptées (version ${cgv ?? "inconnue"}) — ${debutTexte} — ` +
      `intérêt : ${slug} — format souhaité : ${fmt}`;

    const { data: existing } = await db.from("customers").select("id, notes, phone")
      .eq("activity_id", act.id).ilike("email", cleanEmail).maybeSingle();

    let customerId: string;
    if (existing) {
      customerId = existing.id;
      await db.from("customers").update({
        notes: `${existing.notes ?? ""}\n${consentNote}`.trim(),
        // Un numéro déjà connu n'est pas écrasé par une inscription sans numéro
        phone: tel ?? existing.phone ?? null,
        updated_at: new Date().toISOString(),
      }).eq("id", customerId);
    } else {
      const { data: created, error: insErr } = await db.from("customers").insert({
        activity_id: act.id,
        source: "site_formation",
        full_name: cleanName,
        email: cleanEmail,
        phone: tel,
        type: "individual",
        stage: "prospect",
        tags: ["formation", "lead"],
        notes: consentNote,
      }).select("id").single();
      if (insErr || !created) throw new Error("customer_insert_failed");
      customerId = created.id;
    }

    const { error: evtErr } = await db.from("system_events").insert({
      activity_id: agendaAct?.id ?? null,
      source: "API",
      event_type: "formation.lead",
      severity: "info",
      title: `Nouveau prospect formation : ${cleanName} (${slug})`,
      description: `Email : ${cleanEmail}${tel ? ` — tél. ${tel}` : ""} — format souhaité : ${fmt} — ${debutTexte}. Redirigé vers le paiement Stripe.`,
      payload: {
        email: cleanEmail,
        phone: tel,
        product_slug: slug,
        format_pref: fmt,
        customer_id: customerId,
        cgv_version: cgv,
        debut_anticipe: anticipe,
        accepte_le: new Date().toISOString(),
      },
    });
    if (evtErr) console.error("system_events insert failed", evtErr.message);

    return new Response(JSON.stringify({ ok: true, ref: customerId }), { headers: { ...cors, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("formation-lead error", e);
    return new Response(JSON.stringify({ error: "server_error" }), { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
