# Visuel de la variante pilules

Préférence explicite d'Alex : « Réaliste et cinématographique, sur fond sombre ».

Référence fournie par la bibliothèque locale Senria : le visuel Senria des mains tenant une pilule bleue et une pilule rouge.
Édition réalisée avec le générateur imagegen intégré, fond transparent. Aucun appel API facturé séparément, aucune CLI de génération utilisée.
Asset conservé dans ce projet : `public/immersive/senria-hands-cinematic.png` (1774 × 887, RGBA, alpha réellement transparent).

Prompt utilisé :

> Use case: background-extraction / precise-object-edit. Edit the provided Senria artwork to make a production web animation layer. Preserve the same two realistic open human hands, their photorealistic skin texture, anatomy and cinematic blue and subtle red edge lighting. Isolate ONLY the two hands and their black sleeve cuffs on a genuinely transparent background. Remove BOTH capsules/pills entirely, remove all flowing light ribbons, particles, glow clouds and background. There must be no pills, no logo, no text, no shadows floating on transparent empty space. Keep the pair of hands as a wide horizontal composition, palms facing upward in a natural offering pose, separated by a generous empty gap at the center so a separate floating Senria logo can be composited between the palms later. Each palm holds nothing. Fingers anatomically credible; preserve the original natural gesture. Hands enter from lower outside edges; leave generous transparent room above and between the palms. Full fingertips and cuffs fit within canvas, no clipping. Premium dark cinematic photography, clean alpha edges, no checkerboard baked in. Output one wide landscape transparent PNG asset, not a mockup or screenshot.

Les deux pilules et le logo Senria sont rendus ensuite en 3D par Three.js ; aucun logo n'a été redessiné par l'outil d'image. Les mains sont un calque photographique animé par un léger déplacement et une parallaxe ; ce n'est pas un modèle 3D articulé de mains ni une vidéo générée.
