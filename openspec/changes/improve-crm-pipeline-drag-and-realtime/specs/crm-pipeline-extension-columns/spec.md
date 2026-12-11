## Purpose

Permettre au CRM et à son extension de présenter le même pipeline pour chaque espace, y compris les colonnes personnalisées et le placement réel des leads.

## ADDED Requirements

### Requirement: L’extension affiche le pipeline de l’espace sélectionné

L’extension SHALL présenter toutes les colonnes configurées dans leur ordre, avec leurs libellés personnalisés ou localisés et le placement confirmé du lead connu. Un changement d’espace SHALL actualiser les choix et les sélections.

#### Scenario: Une colonne ajoutée ou renommée dans le CRM

- **WHEN** l’utilisateur ouvre ou actualise la fiche de capture ou de modification après un ajout, renommage ou réordonnancement
- **THEN** l’extension SHALL présenter les mêmes colonnes et le même ordre que le CRM de cet espace
- **AND** un lead déjà placé dans une colonne personnalisée ou redirigée SHALL afficher cette colonne comme placement actuel

#### Scenario: Changement d’espace pendant le chargement

- **WHEN** l’utilisateur change d’espace pendant la résolution d’un profil ou la lecture des colonnes
- **THEN** les choix et le lead affichés SHALL appartenir uniquement au nouvel espace

### Requirement: L’extension enregistre le placement avec les règles du CRM

Les nouveaux clients SHALL pouvoir sélectionner une colonne lors de la capture ou de la modification. Les colonnes de résultat SHALL appliquer les mêmes confirmations et droits que dans le CRM. Le protocole SHALL conserver la compatibilité des versions installées avec les champs d’étape commerciale existants.

#### Scenario: Création ou modification dans une colonne personnalisée

- **WHEN** la personne enregistre un lead dans une colonne personnalisée opérationnelle
- **THEN** la création ou le déplacement SHALL être visible dans le CRM et dans l’extension avec le même placement
- **AND** le choix de la colonne SHALL préserver les règles habituelles d’étape commerciale et de jalons

#### Scenario: Colonne retirée ou placement modifié avant l’enregistrement

- **WHEN** le choix affiché n’est plus valide ou que le placement du lead a changé
- **THEN** l’extension SHALL signaler le conflit, conserver les champs en cours de saisie et actualiser les choix
- **AND** le serveur SHALL refuser la destination obsolète ou étrangère à l’espace

#### Scenario: Rattachement à un lead existant

- **WHEN** l’utilisateur confirme un rapprochement de profils
- **THEN** le rattachement SHALL préserver le placement courant jusqu’à un choix explicite de déplacement

#### Scenario: Ancienne version de l’extension

- **WHEN** une version installée continue à envoyer les valeurs d’étape commerciale qu’elle connaît
- **THEN** le serveur SHALL continuer à traiter cette demande selon le contrat existant sans la transformer en validation de vente ou de perte

#### Scenario: Colonne de résultat sélectionnée dans l’extension

- **WHEN** la personne choisit une colonne de résultat dans la liste
- **THEN** l’extension SHALL indiquer la confirmation requise et ouvrir le parcours CRM pour les utilisateurs habilités
- **AND** le choix seul SHALL ne déclencher ni vente ni perte
