# Connecter Minaly à ChatGPT

Le pilote donne accès au CA, au diagnostic et aux agrégats CRM d’un business. Le membre choisit le business dans Minaly. Les droits de chaque module sont vérifiés à chaque appel.

## Préparer le pilote

1. Appliquer la migration Drizzle du changement sur la base de l’environnement visé.
2. Dans ChatGPT Web, ajouter un serveur MCP personnalisé à partir de **Plugins → + → Ajouter un serveur MCP personnalisé**. Utiliser l’URL HTTPS de Minaly suivie de `/api/mcp` et choisir OAuth. ChatGPT s’identifie avec son document CIMD `https://chatgpt.com/oauth/client.json`; aucun secret de client n’est à saisir.
3. Configurer `MCP_OAUTH_REDIRECT_URI` avec l’URL stable `https://chatgpt.com/connector_platform_oauth_redirect`. Définir `MCP_OAUTH_ORIGIN` avec l’origine HTTPS exacte de l’application en local et en production. En preview Vercel, l’origine provient de `VERCEL_URL`. Le serveur valide le document CIMD de ChatGPT, la portée `minaly:read`, PKCE S256 et le renouvellement `offline_access`.
4. Déployer l’environnement configuré, puis connecter le plugin en privé. S’identifier sur Minaly et autoriser un business.

Le document de découverte OAuth est à `/.well-known/oauth-authorization-server`. La découverte de la ressource est à `/.well-known/oauth-protected-resource/api/mcp`. Sans jeton, l’endpoint renvoie un défi OAuth HTTP 401.

## Vérifier le pilote

- Dans une conversation, sélectionner le plugin et comparer le CA du mois avec le tableau de bord. Tester aussi le diagnostic et les ventes CRM par source. Vérifier les dates, les liens sources et la distinction entre zéro et donnée manquante.
- Ouvrir `/mcp-connect` et choisir **Déconnecter ChatGPT**. Les nouveaux appels et le renouvellement doivent échouer avec les jetons précédents.

La connexion privée dépend des droits de l’espace ChatGPT. L’environnement doit être accessible au client MCP, soit en HTTPS avec un endpoint joignable, soit avec un tunnel MCP autorisé.
