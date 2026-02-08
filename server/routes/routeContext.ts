import * as http from 'http';

export interface RouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  pathname: string;
  getBody: () => Promise<any>;
}
