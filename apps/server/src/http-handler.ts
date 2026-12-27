/** `address` is the socket peer, which a web `Request` does not carry. */
export type HttpHandler = (request: Request, client: { address: string }) => Promise<Response>;
