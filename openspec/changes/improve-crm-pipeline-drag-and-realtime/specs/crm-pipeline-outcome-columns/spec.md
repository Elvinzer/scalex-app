## Purpose

Afficher les deals gagnés et perdus dans des colonnes choisies par le business tout en conservant les résultats commerciaux et financiers existants.

## ADDED Requirements

### Requirement: Le business choisit ses colonnes de résultat

Un membre habilité à gérer le pipeline SHALL pouvoir associer à chacun des résultats gagné et perdu une colonne configurée, système ou personnalisée, ou laisser cette association vide. Les deux résultats SHALL avoir des destinations distinctes et au moins une colonne SHALL rester disponible pour le travail en cours.

#### Scenario: Affectation d’une colonne utilisée pour des leads en cours

- **WHEN** le gestionnaire désigne une colonne de résultat
- **THEN** les résultats déjà confirmés SHALL être affichés dans cette colonne, selon les filtres du tableau
- **AND** les leads qui devraient y arriver depuis une étape opérationnelle SHALL rester accessibles dans une destination opérationnelle indiquée par le gestionnaire
- **AND** la configuration SHALL préserver l’étape, le résultat, la vente et l’historique de chaque lead

#### Scenario: Renommage, réaffectation ou suppression

- **WHEN** le gestionnaire renomme, réordonne, retire ou remplace l’association d’une colonne
- **THEN** le tableau et l’extension SHALL refléter la configuration confirmée
- **AND** la suppression d’une colonne associée SHALL exiger un remplacement explicite ou la désactivation de l’association
- **AND** la configuration SHALL ne créer, annuler ou dupliquer aucune vente ni aucun événement de perte

### Requirement: Un dépôt dans une colonne de résultat demande confirmation

Le dépôt et les sélecteurs SHALL proposer le parcours de validation adapté à la colonne choisie. Le placement terminal SHALL suivre le résultat confirmé. Les opérations commerciales SHALL conserver leurs permissions, contrôles et protections contre les doublons.

#### Scenario: Dépôt vers Deal gagné

- **WHEN** un utilisateur éligible choisit la colonne associée au résultat gagné
- **THEN** le CRM SHALL demander la validation de vente avec les contrôles existants
- **AND** l’annulation ou l’échec SHALL laisser le résultat et le placement inchangés
- **AND** une validation réussie SHALL afficher le lead gagné en réutilisant la vente liée selon les règles financières existantes

#### Scenario: Dépôt vers Deal perdu

- **WHEN** un utilisateur autorisé choisit la colonne associée au résultat perdu
- **THEN** le CRM SHALL demander le motif de perte et proposer la note facultative existante
- **AND** le résultat et le placement terminal SHALL apparaître après confirmation du motif

#### Scenario: Résultat déjà confirmé ou retiré

- **WHEN** un lead est déjà conclu ou est réouvert par le parcours existant
- **THEN** il SHALL se projeter une seule fois dans le tableau selon son résultat confirmé et sa colonne opérationnelle
- **AND** un déplacement ordinaire SHALL ne pas rouvrir le lead, changer son résultat ou modifier la vente liée

#### Scenario: Aucun rôle terminal configuré

- **WHEN** le business n’a associé aucune colonne de résultat
- **THEN** le tableau SHALL conserver les règles actuelles de placement et de visibilité des résultats
