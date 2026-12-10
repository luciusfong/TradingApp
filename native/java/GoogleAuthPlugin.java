package com.zlhng.tradingapp;

import android.accounts.Account;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.auth.api.identity.RevokeAccessRequest;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;

import java.util.Arrays;
import java.util.List;

/**
 * Google sign-in for portfolio sync (src/lib/google.ts). Uses Google Identity Services'
 * AuthorizationClient to get a short-lived access token for the Drive app-data folder
 * (a hidden folder in the user's own Drive that only this app can see) plus the user's
 * id and email. Google matches the app to its OAuth client by package name and signing
 * certificate, so no client id or secret is kept in the app. No refresh token is stored:
 * a fresh access token is asked for silently whenever the old one expires.
 */
@CapacitorPlugin(name = "GoogleAuth")
public class GoogleAuthPlugin extends Plugin {
    static final List<Scope> SCOPES = Arrays.asList(
            new Scope("https://www.googleapis.com/auth/drive.appdata"),
            new Scope("openid"),
            new Scope("email"));

    private ActivityResultLauncher<IntentSenderRequest> launcher;
    private PluginCall pending;

    @Override
    public void load() {
        // Registered while the activity is being created, as the Activity Result API requires.
        launcher = getActivity().registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), r -> {
            PluginCall call = pending;
            pending = null;
            if (call == null) return;
            try {
                AuthorizationResult res = client().getAuthorizationResultFromIntent(r.getData());
                done(call, res);
            } catch (ApiException e) {
                call.reject(e.getMessage(), String.valueOf(e.getStatusCode()), e);
            } catch (Exception e) {
                call.reject("Sign-in was cancelled.", "canceled", e);
            }
        });
    }

    private AuthorizationClient client() {
        return Identity.getAuthorizationClient(getActivity());
    }

    /** interactive: may show Google's account chooser and consent screen. email: the account to use. */
    @PluginMethod
    public void authorize(PluginCall call) {
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        String email = call.getString("email");
        AuthorizationRequest.Builder b = AuthorizationRequest.builder().setRequestedScopes(SCOPES);
        if (email != null && !email.isEmpty()) b.setAccount(new Account(email, "com.google"));
        client().authorize(b.build())
                .addOnSuccessListener(res -> {
                    if (!res.hasResolution()) { done(call, res); return; }
                    if (!interactive || res.getPendingIntent() == null) { call.reject("Sign in to Google again.", "needs_consent"); return; }
                    if (pending != null) pending.reject("Another sign-in started.", "canceled");
                    pending = call;
                    launcher.launch(new IntentSenderRequest.Builder(res.getPendingIntent().getIntentSender()).build());
                })
                .addOnFailureListener(e -> call.reject(e.getMessage(), e instanceof ApiException ? String.valueOf(((ApiException) e).getStatusCode()) : "failed", e));
    }

    /** Drops a token Google refused, so the next authorize() fetches a new one. */
    @PluginMethod
    public void clearToken(PluginCall call) {
        String token = call.getString("token");
        if (token == null || token.isEmpty()) { call.resolve(); return; }
        client().clearToken(ClearTokenRequest.builder().setToken(token).build())
                .addOnSuccessListener(v -> call.resolve())
                .addOnFailureListener(e -> call.resolve());
    }

    /** Sign out: withdraws the app's access to this Google account, so the next sign-in asks again. */
    @PluginMethod
    public void revoke(PluginCall call) {
        String email = call.getString("email");
        if (email == null || email.isEmpty()) { call.resolve(); return; }
        client().revokeAccess(RevokeAccessRequest.builder().setAccount(new Account(email, "com.google")).setScopes(SCOPES).build())
                .addOnSuccessListener(v -> call.resolve())
                .addOnFailureListener(e -> call.reject(e.getMessage(), "failed", e));
    }

    private void done(PluginCall call, AuthorizationResult res) {
        String token = res.getAccessToken();
        if (token == null) { call.reject("Google returned no access token.", "failed"); return; }
        JSObject o = new JSObject();
        o.put("accessToken", token);
        call.resolve(o);
    }
}
