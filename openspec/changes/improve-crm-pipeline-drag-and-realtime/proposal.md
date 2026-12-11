## Why

Sur `/crm/pipeline`, le dépôt attend l’écriture et une relecture du tableau. Cette relecture ramène les colonnes à leur première page. Deux personnes dans le même espace CRM peuvent aussi voir des placements différents jusqu’au prochain chargement.

## What Changes

- Rendre le glisser-déposer fluide sur grand écran, avec un aperçu qui suit le pointeur, une cible visible et un défilement horizontal. Conserver le sélecteur d’étape pour le clavier et le mobile.
- Afficher le déplacement et ses compteurs dès le dépôt, puis réconcilier avec la base en conservant les filtres, les pages chargées et la position de lecture.
- Synchroniser les cartes, les compteurs et la configuration du tableau entre sessions autorisées du même espace. Gérer les déplacements simultanés, les erreurs réseau et la reconnexion.
- Donner à l’extension les mêmes colonnes configurées que le tableau pour la capture et la mise à jour, avec le placement actuel et les libellés de l’espace sélectionné.
- Permettre aux personnes qui gèrent le pipeline d’associer deux colonnes existantes aux résultats « Deal gagné » et « Deal perdu ». Afficher les leads conclus dans les colonnes associées et utiliser les parcours de validation de vente ou de perte lorsqu’on y dépose une carte.
- Mettre la spécification responsive en accord avec le tableau personnalisable déjà livré et vérifier que les transitions, l’historique, les statistiques et les droits conservent leur comportement.

## Capabilities

### New Capabilities

- `crm-pipeline-collaboration` couvre le dépôt immédiat, la synchronisation du tableau et la résolution des conflits.
- `crm-pipeline-extension-columns` couvre la lecture, la sélection et la mise à jour des colonnes configurées depuis l’extension.
- `crm-pipeline-outcome-columns` couvre l’affectation des résultats aux colonnes et le déclenchement des validations existantes.

### Modified Capabilities

- `crm-responsive-workspace` décrit les colonnes configurées tout en conservant la pagination par colonne et les parcours tactiles et clavier.

## Impact

- Tableau, fiche latérale, résumé, réglages et lectures et écritures du Pipeline CRM.
- Extension, contrat de capture et de modification, modèles de pipeline et parcours de validation de vente et de perte.
- Supabase Realtime, migration Drizzle et politique d’accès au canal, règle CSP pour le WebSocket de production.
- La collaboration porte sur les données du tableau. L’édition collaborative du formulaire de fiche et le classement manuel à l’intérieur d’une colonne sont hors périmètre.
