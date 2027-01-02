# Rétractation — mise en service et exploitation

Mise en service explicitement autorisée le 2 janvier 2027 : migrations distantes `20270102110930` et `20270102110945` appliquées, fonction `entreprise-withdrawal` v1 active et cron chaque minute. Les noms locaux correspondent à l’historique Supabase. L’essai réel d’e-mail unique a été reçu dans iCloud avant la mise en service ; aucun nouvel e-mail de test ne doit être envoyé. Le contrôle final du site ne confirme aucun dépôt fictif.

Le lien « Renoncer au contrat ici » ouvre `/retractation`, sans connexion. Le client remplit sa déclaration, la relit, puis clique sur « Confirmer la rétractation ». Le serveur enregistre la déclaration et son horodatage avant de tenter l'envoi d'un accusé. Le même texte est téléchargeable en TXT et imprimable. La fonction ne vérifie pas automatiquement l'éligibilité et ne déclenche aucun remboursement. Le traitement du dossier reste à effectuer par Senria.

## Vérification locale

Prérequis : Node conforme à `package.json`, Docker démarré, image `postgres:17-alpine` disponible. Les tests ne chargent aucune configuration secrète de production.

```sh
npm ci --ignore-scripts
npm test
deno check --node-modules-dir=none supabase/functions/entreprise-withdrawal/index.ts
npm run build
```

Pour un essai dans le navigateur, deux terminaux dans cette copie :

```sh
npm run test:withdrawal:local
```

```sh
PUBLIC_SUPABASE_URL=http://127.0.0.1:8789 PUBLIC_WITHDRAWAL_ENDPOINT=http://127.0.0.1:8788 PUBLIC_WITHDRAWAL_LOCAL_TEST=true npm run dev -- --host 127.0.0.1 --port 4327
```

Ouvrir `http://127.0.0.1:4327/retractation`. Utiliser uniquement des identités fictives et des adresses en `example.test`. La base PostgreSQL tourne dans un conteneur éphémère, sans port exposé sur l'hôte. Le serveur local n'écoute que sur `127.0.0.1`. Les e-mails sont capturés dans `.withdrawal-local-test/outbox.json` ; aucun appel au fournisseur de messagerie n'est effectué. Ce répertoire est ignoré par git et doit rester réservé aux données fictives. Les deux serveurs se ferment avec Ctrl+C ; cela supprime la base locale.

Les chemins locaux `/__test/state`, `/__test/mail-failure` et `/__test/conflict-next` servent uniquement au banc d'essai ; ils ne sont pas inclus dans la fonction Supabase.

## Mise en service ultérieure — après accord de publication

1. Relire le diff de la branche et intégrer les changements sans écraser les modifications déjà présentes dans la copie principale. Ne pas copier `node_modules`, `.env`, `.withdrawal-local-test`, `dist` ou `.vercel`.
2. Appliquer la seule migration `20270102110930_entreprise_withdrawals.sql` au projet prévu, après revue. Elle crée deux tables privées (déclarations et compteurs éphémères) et cinq RPC exécutables uniquement avec le rôle serveur. Aucun achat ni paiement n'est modifié.
3. Vérifier la clé Resend et le domaine d'envoi autorisé `senria.app`, pour l'expéditeur `contact@senria.app`. Configurer `RESEND_API_KEY` dans les secrets de la fonction ; aucune clé privée ne doit être placée dans une variable `PUBLIC_*`.
4. Générer un secret aléatoire d'au moins 32 caractères : même valeur dans `WITHDRAWAL_DISPATCH_SECRET` (fonction) et dans Vault, nom `senria_entreprise_withdrawal_dispatch_secret`. Ne pas inscrire cette valeur dans le dépôt ni la partager dans un compte rendu.
5. Générer un autre secret aléatoire d’au moins 32 caractères : `WITHDRAWAL_GATEWAY_SECRET`, identique dans les variables privées Vercel et les secrets de la fonction Supabase. Déployer la fonction `entreprise-withdrawal` avec `verify_jwt=false` : le dépôt exige ce secret serveur et son jeton de quota. Le navigateur appelle seulement `/api/retractation`, sur le serveur Vercel du site, sans connexion client. La reprise `/dispatch` exige une autorisation signée de moins de 90 secondes, utilisable une seule fois, calculée avec son secret distinct. Les origines autorisées sont `https://entreprise.senria.app` et `https://formation-vente-alex.vercel.app`. La passerelle est prévue pour l’hébergement Vercel : elle utilise uniquement `x-vercel-forwarded-for`, réécrit par cet hébergeur. Un changement d’hébergeur exige de revoir cette frontière de confiance ; pas de repli sur un en-tête client libre.
6. Vérifier les extensions `pg_cron`, `pg_net` et Vault. Exécuter `supabase/operations/enable-withdrawal-dispatch.sql` pour la reprise automatique chaque minute. Le secret est lu dans Vault à l’exécution, sans apparaître dans le texte de la tâche ni dans la file pg_net. Seuls une date et une signature temporaire y passent ; le serveur refuse leur réutilisation. Le tick nettoie aussi les compteurs expirés et ne fait aucun appel HTTP quand la file est vide.
7. Tester de bout en bout avec une adresse détenue par Senria, avec autorisation d'envoyer cet e-mail : réception réelle, copie au prestataire, preuve téléchargée identique et horodatage enregistré. Les tests locaux ne prouvent pas la délivrabilité réelle.
8. Publier le site seulement après ces vérifications. Ne pas conserver les variables locales `PUBLIC_WITHDRAWAL_*` en production. L'URL publique attendue sera `https://entreprise.senria.app/retractation`. Vérifier le lien depuis l'accueil, la page des séances et les pages légales, puis sur téléphone.

Le serveur utilise l'heure PostgreSQL et fige le texte de l'accusé au dépôt. L'identifiant de tentative reste identique lors d'une reprise réseau, et une clé d'idempotence stable est utilisée auprès de Resend. Le bail d'envoi évite les prises en charge simultanées. Les reprises automatiques cessent après huit essais ou 23 heures depuis le premier essai, avant l'expiration de la fenêtre d'idempotence de 24 heures du fournisseur. Un dossier peut donc nécessiter une intervention si le service d'envoi reste indisponible.

## Exploitation et traitement

Chaque accusé est adressé au client avec copie cachée à `contact@senria.app`. Il ne valide ni le droit à rétractation ni un remboursement. Contrôler le contrat concerné et traiter le dossier selon les droits applicables ; ne pas se fier à la seule possession de l'adresse e-mail déclarée pour communiquer des informations confidentielles sur un achat ou modifier ses coordonnées de remboursement.

Les déclarations sont conservées même si la limitation de trois accusés par heure pour une même adresse diffère leur envoi. Un jeton HMAC calculé par le serveur Vercel limite à dix nouveaux dépôts par adresse IPv4 ou préfixe IPv6 /64 et par heure UTC, avec rotation horaire. Il n'y a pas de quota global que dix faux dépôts pourraient saturer pour tous les clients. Les reprises des identifiants déjà enregistrés restent possibles, sans consommer de nouveau quota. Le formulaire indique l'e-mail de recours si le service est indisponible. Aucun motif, compte ni numéro de commande obligatoire n'est demandé.

L'adresse IP brute n'est ni transmise à Supabase par cette fonction ni enregistrée dans sa table. Seuls un jeton pseudonymisé et un compteur éphémère sont stockés séparément des déclarations ; la reprise planifiée et chaque nouveau dépôt purgent les compteurs vieux de plus de deux heures. Le secret ne doit jamais être placé dans une variable `PUBLIC_*`. L'en-tête Origin n'est pas une authentification ; les accès directs à la fonction sans le secret serveur sont refusés. La surcharge de destination locale est ignorée dans le build de production.

Ces limites réduisent les abus d'une source unique, sans éliminer les attaques distribuées. Aucun CAPTCHA tiers ni nouveau fournisseur n'a été ajouté. Une protection complémentaire de l'hébergeur peut être envisagée si le trafic le justifie, avec vérification de son coût et des effets sur l'accès légitime. Une adresse réseau peut être partagée par plusieurs clients ; l'alternative par e-mail reste affichée.

## Textes légaux et conservation

Les trois pages complètes sont datées du 2 janvier 2027. Les prix des CGV restent lus depuis le même catalogue que les offres, et les coordonnées depuis `seller.mjs`. Toute évolution des prestations ou de leurs durées exige une révision du contenu contractuel, de la version acceptée et de la confirmation adressée au client. Les anciennes preuves doivent rester figées.

Les suppressions des questionnaires à trois mois, des audios/transcriptions à trente jours et des notifications Telegram à trente jours sont des règles d’exploitation acceptées par Alex. Cette livraison n’ajoute pas de purge automatique pour ces autres outils ; elles doivent être appliquées manuellement dans les données et copies concernées tant qu’une automatisation distincte n’est pas mise en place. Ne pas enregistrer d’audio sans accord séparé et supprimer les fichiers dès qu’ils ne sont plus utiles.

L'adresse e-mail déclarée n'est pas vérifiée au préalable : le formulaire peut donc être détourné pour faire recevoir un accusé à un tiers. Le texte du contrat est repris dans cet e-mail parce que l'accusé doit conserver le contenu de la déclaration. Le supprimer au profit d'un simple lien affaiblirait cette preuve. Ne pas considérer les limites réseau comme une élimination du risque de spam ; contrôler le taux d'abus et la réputation d'envoi avant et après toute mise en service. Les domaines de prévisualisation et les alias non prévus ne sont volontairement pas autorisés à envoyer des notifications réelles.

À consulter dans un accès administrateur, sans publier les résultats :

```sql
select id, submitted_at, email_status, email_attempts, last_error_code
from public.entreprise_withdrawals
where closed_at is null and (email_status = 'attention'
   or (email_status <> 'sent' and submitted_at < now() - interval '15 minutes'))
order by submitted_at;
```

La tâche de reprise prépare automatiquement une alerte dans le journal Pilotage360 et son badge d’erreur quand un accusé reste en attente plus de 15 minutes ou nécessite une vérification. Un volume d’au moins 30 dépôts en une heure crée également un avertissement. Les alertes ne contiennent que des compteurs et sont limitées à une occurrence par type et par heure. Vérifier également l’exécution de la tâche cron : si elle est arrêtée, elle ne peut pas produire sa propre alerte. En cas d'état `attention`, consulter le journal du fournisseur avant tout renvoi manuel pour éviter un doublon. Ne pas réinitialiser automatiquement un dossier vieux de plus de 23 heures. Ces alertes sont activées par la migration de mise en service ; aucun message de test n’est créé en production.

Après traitement, renseigner `closed_at`. Prévoir la purge des dossiers clos au terme de la durée indiquée dans la politique de confidentialité (en principe cinq ans, sous réserve d'une obligation légale ou d'un litige), avec accès restreint pendant l'archivage. Ce code ne programme pas de purge sans examen des dossiers. Éviter les copies dans les journaux : seuls des codes techniques sans contenu de déclaration sont journalisés par la fonction.

En cas de retrait de la fonctionnalité, conserver les déclarations déjà reçues et les modalités de notification légales. Ne pas supprimer la table pour revenir sur une publication. Le fonctionnement de la reprise nécessite de maintenir la fonction, ses secrets et la tâche cron disponibles.

## Références vérifiées

- [Code de la consommation, D221-5](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000053303365/) : accès, informations, confirmation et accusé.
- [Code de la consommation, L221-21](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000053310520) : fonction de rétractation en ligne.
- [Resend : envoi d'e-mail](https://resend.com/docs/api-reference/emails/send-email) et [idempotence](https://resend.com/docs/dashboard/emails/idempotency-keys).

- [Vercel : en-têtes de requête](https://vercel.com/docs/headers/request-headers) : frontière de confiance de l’adresse réseau.

## Contrôles supplémentaires avant activation

La passerelle est configurée pour une durée Vercel maximale de 60 secondes. Le build et la vraie route Astro ont été exécutés localement sous Node 24, comme le projet Vercel ; `getSecret` fournit bien le secret à l’exécution sans schéma supplémentaire. Les trois traitements du lot attendent tous leur fin, même si l’un échoue, avant de rendre le résultat. Les anciens dossiers d’un destinataire gardent la priorité.

Le script de reprise ne révoque pas les droits des tables système de pg_net : cela éviterait une modification globale qui exige les privilèges du propriétaire de l’extension. Il ne leur confie aucun secret durable. Les droits des autres services sont conservés. Une lecture administrative de la file ne permet pas de retrouver la clé de signature.

Le test avancé `npm run test:withdrawal:operations` vérifie le script complet avec l’image Supabase PostgreSQL `17.6.1.106` déjà installée, Vault, pg_cron et pg_net réels. Le réseau du conteneur est coupé et la requête HTTP est annulée par rollback : aucune sortie en production. Ce test n’est pas inclus dans `npm test` afin de ne pas imposer cette image supplémentaire pour les tests ordinaires.

Une alerte signale un délai à examiner, y compris si un quota anti-abus l’explique ; elle ne conclut pas automatiquement à une panne. Les refus permanents du fournisseur (400 ou 422) passent directement en vérification, sans huit essais identiques. Les périodes de backoff sans échéance atteinte ne déclenchent pas de requête HTTP. La limite par destinataire peut encore justifier un contrôle périodique tant qu’un dossier attend.
