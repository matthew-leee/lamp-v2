# Multi-stage production Dockerfile for Next.js storefront & admin studio (OPS-01).
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .
RUN mkdir -p public/uploads public/demo-assets
ARG NEXT_PUBLIC_BRAND_NAME
ARG NEXT_PUBLIC_BRAND_NAME_NATIVE
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_CURRENCY=HKD
ARG NEXT_PUBLIC_LOCALES=en,zh-HK
# CARD-02 / PAY-FEE-01: card checkout switch + Stripe commission defaults.
# Must match the `web.build.args` block in docker-compose.yml, otherwise the
# NEXT_PUBLIC_* values are baked into the client bundle as `undefined`.
ARG NEXT_PUBLIC_CARD_CHECKOUT_ENABLED=
ARG NEXT_PUBLIC_STRIPE_FEE_PERCENT=
ARG NEXT_PUBLIC_STRIPE_FEE_FIXED=
ARG NEXT_PUBLIC_LIT_CHROME_ENABLED=
ENV NEXT_PUBLIC_BRAND_NAME=${NEXT_PUBLIC_BRAND_NAME}
ENV NEXT_PUBLIC_BRAND_NAME_NATIVE=${NEXT_PUBLIC_BRAND_NAME_NATIVE}
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_CURRENCY=${NEXT_PUBLIC_CURRENCY}
ENV NEXT_PUBLIC_LOCALES=${NEXT_PUBLIC_LOCALES}
ENV NEXT_PUBLIC_CARD_CHECKOUT_ENABLED=${NEXT_PUBLIC_CARD_CHECKOUT_ENABLED}
ENV NEXT_PUBLIC_STRIPE_FEE_PERCENT=${NEXT_PUBLIC_STRIPE_FEE_PERCENT}
ENV NEXT_PUBLIC_STRIPE_FEE_FIXED=${NEXT_PUBLIC_STRIPE_FEE_FIXED}
ENV NEXT_PUBLIC_LIT_CHROME_ENABLED=${NEXT_PUBLIC_LIT_CHROME_ENABLED}
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/research-data ./research-data
USER node
EXPOSE 3002
CMD ["npm", "run", "start"]
