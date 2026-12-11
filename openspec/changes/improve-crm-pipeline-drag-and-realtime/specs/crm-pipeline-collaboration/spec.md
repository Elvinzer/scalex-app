## Purpose

Permettre un déplacement immédiat des cartes du Pipeline CRM et faire converger les tableaux ouverts dans un même espace après chaque modification confirmée.

## ADDED Requirements

### Requirement: Le déplacement est fluide et réversible

Le Pipeline SHALL afficher un aperçu qui suit le pointeur et rend la cible identifiable, y compris dans une colonne vide ou hors de la zone visible au départ. Un dépôt valide vers une colonne opérationnelle et la commande équivalente SHALL afficher immédiatement le placement et les compteurs locaux. Une destination de résultat SHALL suivre le parcours de confirmation prévu pour cette colonne. Le serveur confirme chaque écriture.

#### Scenario: Dépôt sur une colonne voisine ou hors écran

- **WHEN** l’utilisateur saisit une carte et atteint une autre colonne, éventuellement par défilement horizontal
- **THEN** la cible SHALL rester visible pendant le geste
- **AND** la carte SHALL passer une seule fois dans la colonne cible dès le dépôt, même si le réseau est ralenti
- **AND** son déplacement SHALL rester identifiable comme en attente jusqu’à confirmation
- **AND** ses contrôles ouvrent toujours la fiche, le profil et le sélecteur lorsqu’ils sont activés normalement

#### Scenario: Annulation ou dépôt sans changement

- **WHEN** l’utilisateur annule le geste, lâche hors d’une cible ou revient dans la colonne d’origine
- **THEN** le placement SHALL rester identique sans écriture
- **AND** la navigation, le scroll et le focus SHALL rester utilisables

#### Scenario: Échec pendant un autre déplacement

- **WHEN** un déplacement échoue et qu’une autre carte a été déplacée entre-temps
- **THEN** seul le placement refusé SHALL être réconcilié avec la base et le motif SHALL être perceptible
- **AND** l’autre déplacement et ses compteurs SHALL rester cohérents

### Requirement: Le tableau reflète les modifications confirmées

Les sessions autorisées ouvertes dans le même espace SHALL refléter automatiquement les ajouts, suppressions, changements de colonne, conclusions, réouvertures, changements visibles sur les cartes et modifications de la configuration du Pipeline après confirmation en base. Cette synchronisation SHALL couvrir les écritures des autres écrans CRM, de l’extension, des imports et des automatismes lorsqu’elles modifient ces données.

#### Scenario: Mise à jour avec filtres et pages déjà chargées

- **WHEN** une autre session modifie un résultat pendant une recherche appliquée, avec plusieurs pages ouvertes
- **THEN** cartes, compteurs filtrés par colonne et total global SHALL refléter l’état confirmé
- **AND** la profondeur de lecture SHALL être conservée dans la limite des résultats restants
- **AND** un chargement de page commencé avant la modification SHALL ne produire ni doublon, ni omission persistante, ni retour à des filtres précédents

#### Scenario: Modification distante pendant un geste ou une saisie

- **WHEN** une modification arrive pendant un glissement ou lorsque la fiche latérale contient une saisie en cours
- **THEN** la mise à jour SHALL éviter de déplacer la cible sous le pointeur et conserver la saisie
- **AND** si la carte ou la cible du geste disparaît, le geste SHALL être annulé ou refusé proprement

#### Scenario: Événements manqués ou reçus plusieurs fois

- **WHEN** une session ouvre le tableau, se reconnecte, revient au premier plan ou reçoit des notifications en retard ou répétées
- **THEN** elle SHALL retrouver l’état confirmé sans rechargement manuel
- **AND** une réponse devenue obsolète SHALL ne pas écraser un état plus récent

### Requirement: Les déplacements concurrents préservent les transitions CRM

Chaque déplacement SHALL partir d’un placement attendu et être traité de manière idempotente. Le tableau SHALL conserver les effets commerciaux de ses colonnes système et le comportement de ses colonnes personnalisées.

#### Scenario: Deux sessions déplacent le même lead

- **WHEN** deux personnes déplacent la même carte depuis le même état vers des destinations différentes
- **THEN** le premier déplacement accepté SHALL être conservé
- **AND** la seconde session SHALL recevoir le placement confirmé et pouvoir effectuer un nouveau déplacement explicite

#### Scenario: Une réponse est perdue après l’écriture

- **WHEN** une session retransmet la même opération après une réponse perdue, y compris après un déplacement ultérieur
- **THEN** le serveur SHALL ne produire ni second événement d’historique ni nouveau changement du placement
- **AND** il SHALL permettre à la session de retrouver le placement actuel

#### Scenario: Navigation pendant un dépôt en attente

- **WHEN** l’utilisateur quitte le tableau avant la confirmation et y revient
- **THEN** le placement SHALL être réconcilié ou clairement signalé comme en attente ou en échec

#### Scenario: Destination système ou personnalisée

- **WHEN** un lead est déplacé vers une colonne opérationnelle système ou personnalisée
- **THEN** une colonne système SHALL appliquer la transition commerciale et son historique comme aujourd’hui
- **AND** une colonne personnalisée SHALL modifier le placement visuel en conservant l’étape commerciale et ses statistiques

### Requirement: La collaboration respecte les droits du CRM

Toute lecture, écriture et souscription SHALL respecter l’espace actif et les permissions CRM. Les notifications SHALL contenir uniquement les informations de routage nécessaires, sans coordonnées, noms, notes ni contenu d’une carte.

#### Scenario: Navigation entre deux espaces ou retrait d’accès

- **WHEN** un utilisateur change d’espace ou perd l’accès au CRM de l’espace courant
- **THEN** les réponses d’un ancien espace SHALL ne jamais alimenter le nouveau tableau
- **AND** les lectures et écritures sans permission SHALL être refusées
- **AND** la session SHALL fermer le canal concerné dès qu’elle constate le retrait d’accès

#### Scenario: Un membre consulte le tableau sans gérer sa configuration

- **WHEN** un membre a accès au CRM sans le droit de gérer le Pipeline
- **THEN** il SHALL recevoir les modifications autorisées et conserver les actions de lead déjà permises
- **AND** les opérations de gestion de colonnes SHALL rester réservées aux membres habilités
