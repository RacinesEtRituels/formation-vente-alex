// @ts-check
import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';

// https://astro.build/config
export default defineConfig({
  site: "https://formation-vente-alex.vercel.app",
  // Accueil, questionnaire et CGV sont rendus à la demande (prix lus dans Pilotage360) ; le reste est statique.
  adapter: vercel({ maxDuration: 60 }),
  server: { port: 5176 },
});
