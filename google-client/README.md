# Goni's Google client

Gmail and Google Calendar are part of Goni only when it is built with a Google client. Without one, both stay
hidden and everything else works.

1. **Project.** [Make a project](https://console.cloud.google.com/projectcreate) in Google Cloud. Keep it selected
   at the top of the page in every step below.
2. **APIs.** [Turn on the four APIs](https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,gmailmcp.googleapis.com,calendarmcp.googleapis.com):
   Gmail, Google Calendar, Gmail MCP and Calendar MCP.
3. **Consent screen.** In [Branding](https://console.cloud.google.com/auth/branding), click **Get started**. App
   name: `Goni`. Audience: **External**. People who sign in can see the support email.
4. **Test users.** In [Audience](https://console.cloud.google.com/auth/audience), add your Google address under
   **Test users**. Leave the app in **Testing**.
5. **Permissions.** In [Data Access](https://console.cloud.google.com/auth/scopes), click **Add or remove scopes**,
   paste these under **Manually add scopes**, then **Add to table**, **Update** and **Save**:

   ```
   openid
   https://www.googleapis.com/auth/userinfo.email
   https://www.googleapis.com/auth/gmail.readonly
   https://www.googleapis.com/auth/gmail.compose
   https://www.googleapis.com/auth/gmail.modify
   https://www.googleapis.com/auth/calendar.calendarlist.readonly
   https://www.googleapis.com/auth/calendar.events.freebusy
   https://www.googleapis.com/auth/calendar.events.readonly
   ```

6. **Client.** [Create a client](https://console.cloud.google.com/auth/clients/create): type **Desktop app**, with
   **Use this client for an AI-powered agent** turned on. Google refuses every request without that setting.
7. **File.** Download the client's JSON file and save it here as `google.json`. Git ignores it.
8. Build Goni again.

`GONI_WITHOUT_GOOGLE=1` builds Goni without the client even if the file is here, for public releases.
