export interface ApiHealthResponse {
  status: 'ok';
  application: string;
  version: string;
  environment: string;
  timestamp: string;
}

export interface DatabaseHealthResponse {
  status: 'up';
  database: string;
  postgresqlVersion: string;
  postgisVersion: string;
  timestamp: string;
}
