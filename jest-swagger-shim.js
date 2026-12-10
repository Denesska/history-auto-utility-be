// @nestjs/swagger v12 cannot be loaded by jest 30 under CommonJS (its helpers import lodash/negate as an ES default).
// Swagger decorators only describe the API for the generated docs, so unit tests get inert ones. The type helpers
// (PartialType, ...) are real, from @nestjs/mapped-types, because DTO classes extend them.
const mapped = require('@nestjs/mapped-types');

const inert = () => () => undefined;

module.exports = new Proxy(
  {
    __esModule: true,
    PartialType: mapped.PartialType,
    PickType: mapped.PickType,
    OmitType: mapped.OmitType,
    IntersectionType: mapped.IntersectionType,
  },
  {
    get: (target, name) => (name in target ? target[name] : typeof name === 'string' ? inert : undefined),
  },
);
