// Offres et prix lus dans la table `senria_offres` de Pilotage360 (onglet Senria
// Entreprise > Catalogue et devis). Les listes de ce dossier ne servent que de secours,
// si la base ne répond pas.
import { artisanOffers, packArtisan } from "./artisan-offers";
import { coachingOffers } from "./coaching-offers";

const SUPABASE_URL =
	import.meta.env.PUBLIC_SUPABASE_URL ??
	"https://fjfutavsdlnernwtdsfu.supabase.co";
// Clé publique par nature : elle n'ouvre que les offres marquées « sur le site ».
const CLE_PUBLIQUE = "sb_publishable_yX78vUHW5M32ZpCCsqvdmQ_sopgwW7q";
const ATTENTE_MS = 2000;

interface Ligne {
	slug: string;
	categorie: string;
	titre: string;
	description: string | null;
	duree: string | null;
	installation_cents: number;
	mensuel_cents: number;
	lien_paiement: string | null;
}

const SECOURS = { artisanOffers, coachingOffers, pack: packArtisan };
export type Offres = typeof SECOURS;

/** « 1 190 » ou « 49,50 ». */
export const montant = (n: number) =>
	n.toLocaleString("fr-FR", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });

const prixValide = (cents: unknown) => Number.isInteger(cents) && (cents as number) > 0;

/** Range les lignes de la base. Une offre manquante ou incomplète invalide l'ensemble. */
export function rangerOffres(lignes: unknown): Offres | null {
	if (!Array.isArray(lignes)) return null;
	const parSlug = new Map((lignes as Ligne[]).map((l) => [l?.slug, l]));
	const artisans = [];
	for (const { slug } of artisanOffers) {
		const l = parSlug.get(slug);
		if (!l?.titre || !l.description || !prixValide(l.installation_cents) || !prixValide(l.mensuel_cents)) return null;
		artisans.push({ slug, title: l.titre, description: l.description, setup: l.installation_cents / 100, monthly: l.mensuel_cents / 100 });
	}
	const coaching = [];
	for (const { slug } of coachingOffers) {
		const l = parSlug.get(slug);
		if (!l?.titre || !l.description || !l.duree || !prixValide(l.installation_cents)
			|| !l.lien_paiement?.startsWith("https://buy.stripe.com/")) return null;
		coaching.push({ slug, title: l.titre, duration: l.duree, price: l.installation_cents / 100, description: l.description, stripeUrl: l.lien_paiement });
	}
	const p = parSlug.get(packArtisan.slug);
	if (!p || !prixValide(p.installation_cents) || !prixValide(p.mensuel_cents)) return null;
	return {
		artisanOffers: artisans,
		coachingOffers: coaching,
		pack: { slug: packArtisan.slug, setup: p.installation_cents / 100, monthly: p.mensuel_cents / 100 },
	};
}

/** À appeler en tête de page : fixe aussi la durée de cache chez Vercel. */
export async function chargerOffres(reponse: { headers: Headers }): Promise<Offres> {
	let offres: Offres | null = null;
	try {
		const res = await fetch(
			`${SUPABASE_URL}/rest/v1/senria_offres?select=slug,categorie,titre,description,duree,installation_cents,mensuel_cents,lien_paiement&order=ordre`,
			{ headers: { apikey: CLE_PUBLIQUE }, signal: AbortSignal.timeout(ATTENTE_MS) },
		);
		if (!res.ok) throw new Error(`http_${res.status}`);
		offres = rangerOffres(await res.json());
		if (!offres) throw new Error("offre manquante ou incomplète");
	} catch (err) {
		console.error("[offres] prix de secours affichés :", err);
	}
	reponse.headers.set(
		"Cache-Control",
		offres
			? "public, max-age=0, s-maxage=300, stale-while-revalidate=600"
			: "public, max-age=0, s-maxage=60",
	);
	return offres ?? SECOURS;
}
