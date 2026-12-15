# grill-theclient : Node seul, aucune dépendance à installer.
FROM node:22.23.5-alpine
WORKDIR /app
COPY --chown=root:root serveur.mjs outil.mjs package.json ./
COPY --chown=root:root lib ./lib
COPY --chown=root:root public ./public
ENV NODE_ENV=production PORT=4340 HOTE=0.0.0.0 DONNEES=/donnees
# uid 1000 = utilisateur « node » de l'image ; le code reste à root, en lecture seule.
USER node
EXPOSE 4340
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4340/sante').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "/app/serveur.mjs"]
