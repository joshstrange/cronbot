// Every error cronbot raises on purpose. `status` is the HTTP status the server
// answers with; `code` is the stable machine-readable name clients match on.
export class CronbotError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
  }
}

export class NotFound extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('not_found', 404, message, options);
  }
}

export class Ambiguous extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('ambiguous_id', 409, message, options);
  }
}

export class Claimed extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('claimed', 409, message, options);
  }
}

export class Invalid extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('bad_request', 400, message, options);
  }
}

export class Forbidden extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('forbidden', 403, message, options);
  }
}

export class Busy extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('locked', 423, message, options);
  }
}

export class ConfigError extends CronbotError {
  constructor(message: string, options?: ErrorOptions) {
    super('config', 500, message, options);
  }
}
