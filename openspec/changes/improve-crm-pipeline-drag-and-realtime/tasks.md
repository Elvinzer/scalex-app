## 1. Établir la référence

- [ ] 1.1 Capturer le comportement actuel sur un jeu de test isolé de plus de 300 leads, avec plusieurs pages chargées, une colonne vide et des colonnes hors écran. Mesurer le délai du dépôt au prochain affichage, les images du geste, les requêtes déclenchées et les effets sur la pagination.
- [ ] 1.2 Relever le comportement du tableau par défaut et d’un tableau configuré jusqu’à 25 colonnes. Vérifier les règles de recherche et de source, de tri, de redirection et d’accès. Repérer les surfaces qui dépendent encore de l’invalidation CRM après un déplacement.

## 2. Sécuriser le placement et la lecture

- [ ] 2.1 Ajouter la révision de placement et une réponse de mutation canonique. Valider le business et la destination, détecter un départ obsolète, conserver l’historique des étapes système et résoudre les reprises idempotentes sous verrou.
- [ ] 2.2 Vérifier sur la base de test les déplacements système et personnalisés, la suppression d’une colonne et ses redirections, les transitions hors Kanban, la perte et la réouverture ainsi que les effets sur l’historique, les jalons, les KPI et les anciens écrans CRM. Couvrir un lead existant sans placement explicite.
- [ ] 2.3 Vérifier le rejet du second de deux déplacements concurrents, le dépôt vers une colonne supprimée et la reprise avec la même clé après une réponse perdue suivie d’un autre déplacement réussi. Comparer les lignes d’historique et l’état canonique obtenu.
- [ ] 2.4 Ajouter la lecture authentifiée et non mise en cache des fenêtres et compteurs concernés. Préserver le tri, la recherche multi-profils et des lots bornés, avec un curseur recalculé après modification. Vérifier les collisions de pagination lorsque le contenu change avant ou pendant « Voir plus ».

## 3. Fluidifier le tableau

- [ ] 3.1 Mettre en place le calque de glissement, le marquage de cible et l’auto-scroll. Vérifier clic, ouverture de fiche, lien de profil, dépôt hors cible ou dans la colonne de départ, sortie par Échap, colonne vide et réduction de mouvement.
- [ ] 3.2 Partager le placement optimiste entre le geste et le sélecteur. Indiquer l’attente, conserver le focus, traiter un refus carte par carte et enlever la double relecture du chemin de dépôt en vérifiant les autres invalidations.
- [ ] 3.3 Réconcilier la capture locale, la capture fusionnée et les changements depuis la fiche même si le canal est indisponible. Garder la colonne sélectionnée, les scrolls, les brouillons, les résultats des filtres appliqués et les pages déjà chargées.

## 4. Brancher le temps réel

- [ ] 4.1 Ajouter la publication transactionnelle minimale et le canal privé par business. Vérifier la parité des droits, le refus de publication client, l’absence de données métier dans les messages, la charge des imports et l’indépendance des écritures métier lorsque le canal est indisponible.
- [ ] 4.2 Réconcilier les fenêtres affectées au signal. Couvrir le premier abonnement, les signaux pendant le glissement, les doublons, les réponses hors ordre, l’onglet restauré et la reconnexion après plusieurs changements.
- [ ] 4.3 Vérifier la migration Drizzle et ses politiques sur une base de test, la configuration CSP et le WebSocket sur une preview. Valider propriétaire, setter, manager, absence de permission CRM, module désactivé, retrait des droits, et deux onglets du même utilisateur sur des businesses différents.

## 5. Ajouter les colonnes de résultat et aligner l’extension

- [ ] 5.1 Ajouter les réglages des deux rôles de résultat à la configuration existante. Vérifier l’éligibilité des colonnes système et personnalisées, la redirection opérationnelle, le refus de deux rôles dans une colonne et le remplacement ou retrait explicite à la suppression.
- [ ] 5.2 Appliquer la projection de résultat aux pages, compteurs, sélecteurs et réconciliations. Vérifier les leads précédemment conclus, les comptes sans association, les affectations partielles, les filtres et la réouverture. Confirmer que le paramétrage ne modifie aucun événement ni aucune vente.
- [ ] 5.3 Relier le dépôt et les sélecteurs aux validations existantes. Vérifier droits, annulation, motif de perte, note facultative, vente préexistante, reprise après réponse perdue, changement de configuration pendant la confirmation et absence d’effet financier lors d’un dépôt ordinaire.
- [ ] 5.4 Étendre le contrat extension de lecture et d’écriture avec les colonnes configurées, le placement effectif et une détection de compatibilité. Vérifier capture et mise à jour, rôle et redirection, choix obsolète, conservation des champs, absence de déplacement sur une édition sans changement de colonne et historique attribué à l’extension.
- [ ] 5.5 Mettre à jour les sélecteurs de capture, d’édition du lead connu et de lead associé à un test A/B, ainsi que le choix après rapprochement ambigu. Vérifier que le rattachement ne déplace pas le lead, qu’un changement de business écarte les données en vol, que chaque colonne se traduit correctement et que les sélections terminales ouvrent le parcours CRM autorisé.
- [ ] 5.6 Tester les versions d’extension installées contre la nouvelle API et la nouvelle extension contre une API antérieure. Vérifier les jalons, les réponses, les tests A/B, l’idempotence et les brouillons, puis documenter les champs ajoutés et l’ordre de déploiement avant de publier.

## 6. Prouver la non-régression

- [ ] 6.1 Vérifier deux sessions autorisées sur la preview. Depuis le tableau, la fiche, l’extension et l’import, contrôler le déplacement des cartes, la création, la suppression, la perte, la réouverture, les modifications de champs visibles et le renommage, réordonnancement ou retrait d’une colonne. Tester un changement indirect via un automatisme d’appels.
- [ ] 6.2 Tester une rafale de modifications et un déplacement distant lors d’un filtre en cours et d’un « Voir plus » simultané. Vérifier les comptes filtrés, le total global, les compteurs des réglages, l’ordre confirmé, l’absence de doublon ou d’omission et la conservation des saisies dans la fiche.
- [ ] 6.3 Rejouer la mesure initiale en visant un geste proche de 60 images/s sur un écran 60 Hz, un affichage local au p95 sous 50 ms même avec du réseau ralenti et un délai intersessions au p95 sous une seconde en réseau normal. Mesurer entre écriture confirmée et affichage observé. Consigner matériel, profil réseau, volume de cartes et traces comparables.
- [ ] 6.4 Vérifier dans le runtime Next avec `next-dev-loop` et agent-browser à 320, 360, 390, 768, 1023, 1024 et 1440 px, clavier compris, et vérifier le geste sur Chromium et Safari. Contrôler le DOM, le scroll, les menus, les erreurs, les annonces et les libellés FR et EN en ouvrant les états concernés. Passer typecheck, lint, tests dont i18n et build de preview. Vérifier l’absence de secrets dans le diff.
