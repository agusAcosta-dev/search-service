import React from 'react';
import { createRoot } from 'react-dom/client';
import { Auth0Provider, useAuth0 } from '@auth0/auth0-react';
import App from './App.jsx';
import './styles.css';

const domain = import.meta.env.VITE_AUTH0_DOMAIN;
const clientId = import.meta.env.VITE_AUTH0_CLIENT_ID;
const audience = import.meta.env.VITE_AUTH0_AUDIENCE;

function WithAuth0() {
  const { isLoading, isAuthenticated, loginWithRedirect, logout, user, getAccessTokenSilently, error } = useAuth0();
  if (isLoading) return <p className="center">Cargando…</p>;
  if (error) {
    return (
      <div className="center">
        <p className="error">Error de login: {error.message}</p>
        {/* la URL vieja (?code/&state/?error) no se puede reusar: se limpia y se reintenta */}
        <button onClick={() => { window.history.replaceState({}, '', '/'); loginWithRedirect(); }}>Reintentar</button>
      </div>
    );
  }
  if (!isAuthenticated) {
    return (
      <div className="center login">
        <h1>Search Service</h1>
        <button onClick={() => loginWithRedirect()}>Ingresar con Google</button>
      </div>
    );
  }
  return (
    <App
      user={user.name || user.email}
      getToken={getAccessTokenSilently}
      onLogout={() => logout({ logoutParams: { returnTo: window.location.origin } })}
    />
  );
}

const root = createRoot(document.getElementById('root'));
if (domain) {
  root.render(
    <Auth0Provider
      domain={domain}
      clientId={clientId}
      authorizationParams={{ redirect_uri: window.location.origin, audience, connection: 'google-oauth2' }}
    >
      <WithAuth0 />
    </Auth0Provider>
  );
} else {
  // Modo dev: sin Auth0 configurado (el admin-api también corre sin auth).
  root.render(<App user="dev-user (sin Auth0)" getToken={async () => null} onLogout={null} />);
}
