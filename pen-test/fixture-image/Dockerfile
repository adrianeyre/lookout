# The pen-test fixtures' one Image (E2, docs/pen-test/fixtures.md): Hosted Sites, the victim,
# the Hostile Container's logs and the egress check, all from fixture.mjs. Built locally by
# `pnpm pen-test:up` and loaded into the throwaway daemon, which cannot pull. Same pinned
# base as Lookout's own Image.
FROM node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
RUN apk add --no-cache openssl
WORKDIR /fixture
COPY fixture.mjs ./
USER node
ENTRYPOINT ["node", "/fixture/fixture.mjs"]
CMD ["idle"]
