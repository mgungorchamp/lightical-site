# Contact form relay (Google Apps Script)

The contact form on lightical.com used to post straight to a public Google Form. Bots can call that address without opening the site, so checks in the browser do not stop them.

Messages now go to a small script in the Google account **lighticalvt@gmail.com**:

1. The browser asks Cloudflare Turnstile for a token (the widget on the form).
2. The browser posts the message and the token to this script.
3. The script checks the token with Cloudflare, rejects junk, then adds a row to a Google Sheet and/or emails you.

GitHub Pages cannot run this check. The script can, and the messages stay in the lighticalvt@gmail.com Google account. A Cloudflare Worker could call Cloudflare, but it would still need a second login to write into that spreadsheet or Gmail. Apps Script already runs as lighticalvt@gmail.com.

The live web app URL is `https://script.google.com/macros/s/AKfycbwNQqcgFCwtIq-4nMSi5i65AytQ-qCj9Fyt8yMiskyYjlL4HldB-aKbbMCYQqWGAqHO-Q/exec`. That is the value of `CONTACT_ENDPOINT`. Sign in as lighticalvt@gmail.com to change the script. A deployment under another account, including an older GuzelBoard account, gets a different URL, and the website keeps calling this one until `CONTACT_ENDPOINT` is updated.

The Turnstile **site key** is in the website (it is public). The **secret key** stays in this script’s settings. Do not put the secret in the website, in this folder, or in email.

## What you will end up with

- A private Google Sheet of messages (and an email for each one, if you want that).
- A web address that ends in `/exec`.
- That address pasted into `assets/js/main.js` as `CONTACT_ENDPOINT`.

Until that address is pasted in, the form does not pretend the message was sent. It tells the visitor the form is not ready yet.

## Before you start

You need:

- The Google account **lighticalvt@gmail.com**, which owns the script, the spreadsheet, and the notification mail.
- The Turnstile **secret key** for the existing widget (site key `0x4AAAAAAGoiskPKNBIJ1FwT`).

Get the secret:

1. Open the Cloudflare dashboard and go to **Turnstile**.
2. Open the widget whose site key is `0x4AAAAAAGoiskPKNBIJ1FwT`.
3. Copy the **Secret key**. Keep it somewhere temporary (a note you will delete). You will paste it into the script in step 3 and nowhere else.

## 1. Create a private spreadsheet

1. Open [Google Sheets](https://sheets.google.com) and create a blank spreadsheet.
2. Name it `Lightical contact form`.
3. Look at the address bar. It looks like:

   `https://docs.google.com/spreadsheets/d/THIS_PART_IS_THE_ID/edit`

4. Copy `THIS_PART_IS_THE_ID`. That is the sheet id.
5. Leave the first tab empty. The script writes the column titles itself.
6. Do not share the spreadsheet with the public. The script runs as you, so it can write to a private sheet. People who fill in the form cannot open the sheet.

## 2. Create the script

1. Open [Google Apps Script](https://script.google.com) and click **New project**.
2. Name the project `Lightical contact form` (click the title at the top left).
3. Select all of the sample code in `Code.gs` and delete it.
4. Open `apps-script/Code.gs` from this website’s repository, copy the whole file, and paste it into the script editor.
5. Click the save icon (or Ctrl+S / Command+S).

You do not need any other file. The editor creates its own app settings when you deploy. `appsscript.json` in this folder is only the permission list for Google’s `clasp` upload tool. The web editor does not use it.

## 3. Add the script properties

These are the script’s private settings. They are not part of the code you pasted.

1. In the left sidebar, click the gear icon **Project settings**.
2. Under **Script properties**, click **Add script property** for each row below.
3. Click **Save script properties**.

| Property | Value |
| --- | --- |
| `TURNSTILE_SECRET` | The secret key you copied from Cloudflare. |
| `TURNSTILE_HOSTNAMES` | `lightical.com` |
| `SHEET_ID` | The spreadsheet id from step 1. |
| `NOTIFY_EMAIL` | The email address that should receive messages. |
| `SHEET_NAME` | Optional. Leave this out to use the first tab. |

`TURNSTILE_HOSTNAMES` is the site name Cloudflare must report, not a list of people. If the site also loads at `www.lightical.com` and the form is used there, set the value to `lightical.com,www.lightical.com`. Do not add `localhost`. A local test is not a real visitor, and this production script will refuse it.

Set both `SHEET_ID` and `NOTIFY_EMAIL` if you can. The sheet is the record. The email is so you notice new messages. You need at least one of them.

## 4. Check the settings

1. Go back to the code (the **Editor** icon, `< >`, in the left sidebar).
2. In the toolbar, open the function menu (it may say `doGet` or `doPost`) and choose `checkConfiguration`.
3. Click **Run**.
4. Google will ask you to allow the script. Choose **lighticalvt@gmail.com**. If you see **Google hasn’t verified this app**, that is normal for a script you just wrote: click **Advanced**, then **Go to Lightical contact form (unsafe)**, then **Allow**. You are allowing that account’s script to send its mail, edit its spreadsheet, and contact Cloudflare.
5. Open **Execution log**. You should see something like:

   ```
   TURNSTILE_SECRET: set (40 characters)
   TURNSTILE_HOSTNAMES: lightical.com
   SHEET_ID: set
   SHEET_NAME: (first tab)
   NOTIFY_EMAIL: you@example.com
   Destination: ok
   ```

The log must not show the secret itself, only that it is set. If a line says `MISSING`, go back to step 3.

## 5. Deploy the web app

1. Click **Deploy** → **New deployment**.
2. Click the gear next to **Select type** and choose **Web app**.
3. Description: `Lightical contact form`.
4. **Execute as:** Me (lighticalvt@gmail.com).
5. **Who has access:** Anyone.
   (In older screens this is “Anyone, even anonymous”. Do not choose “Anyone with a Google account”. Visitors who are not logged in must be able to send a message, and that choice also breaks the form in the browser.)
6. Click **Deploy**. Approve the permissions if asked again.
7. Copy the **Web app URL**. It ends in `/exec`.

Use that `/exec` URL. Do not use the `/dev` URL from the editor. The `/dev` URL asks for a Google login and the form cannot read the reply.

Leave this tab open. You need the URL in step 7.

### If you change the script later

The public URL stays the same only if you update the deployment you already created:

1. **Deploy** → **Manage deployments**.
2. Click the pencil on the web app deployment.
3. **Version** → **New version**.
4. Click **Deploy**.

A brand-new deployment gets a new URL, and the website will still be calling the old one until you paste the new URL.

## 6. Confirm a fake message is rejected

This checks that the secret is in place and that junk is not written to the sheet. The address below is the lighticalvt@gmail.com deployment:

```bash
curl -sL \
  -H 'Content-Type: text/plain;charset=utf-8' \
  --data '{"name":"Test","email":"test@example.com","organization":"","message":"This is a test message","website":"","cf-turnstile-response":"dummy"}' \
  'https://script.google.com/macros/s/AKfycbwNQqcgFCwtIq-4nMSi5i65AytQ-qCj9Fyt8yMiskyYjlL4HldB-aKbbMCYQqWGAqHO-Q/exec'
```

You want:

```text
{"ok":false,"error":"The spam check didn’t succeed. Please try again."}
```

That means Cloudflare accepted your secret and rejected the fake token. The spreadsheet should still be empty.

- If the reply says the message could not be sent, the secret is missing or wrong. Fix `TURNSTILE_SECRET`, create a **New version** of the same deployment (see above), and try again.
- If the reply says the address only accepts contact form submissions, curl followed a redirect and dropped the message. Run the same command again with `--post301 --post302` added after `-sL`.

Opening the `/exec` URL in a browser should show the “only accepts contact form submissions” line. That is expected. Browsers open it with GET. The form uses POST.

## 7. Paste the URL into the website

1. In the repository, open `assets/js/main.js`.
2. Find `CONTACT_ENDPOINT`.
3. Put the `/exec` URL between the quotes:

   ```javascript
   var CONTACT_ENDPOINT = 'https://script.google.com/macros/s/AKfycbwNQqcgFCwtIq-4nMSi5i65AytQ-qCj9Fyt8yMiskyYjlL4HldB-aKbbMCYQqWGAqHO-Q/exec';
   ```

4. Commit that change and push it to `main`. GitHub Pages updates the site from `main` a minute or two later.

Do this only after step 6 succeeds. The site key is already filled in. Leave it as it is.

## 8. Send a real message

1. Open [https://lightical.com/#contact](https://lightical.com/#contact).
2. Fill in the form and send it.
3. You should see “Thanks, your message was sent.”
4. Check the spreadsheet and your inbox. The email’s reply-to address is the visitor’s address, so you can reply normally.

The sheet columns are **Timestamp**, **Name**, **Email**, **Organization**, **Message**, **Hostname**. Times are US Eastern. Leave those columns as they are. New messages are added underneath. Values that look like formulas are saved as text.

## 9. Close the old Google Form

Bots already know the old form address, and it is still in older copies of the website. Closing it is what stops them.

1. Open the existing Lightical contact Google Form (the one this site used to submit to).
2. Open the **Responses** tab.
3. Turn off **Accepting responses**.
4. You can leave the form in place so old responses stay available. New posts should stop.

## If the live form shows an error

- “This form isn’t ready to send messages yet” means `CONTACT_ENDPOINT` is still empty. Do step 7.
- “The spam check didn’t succeed” means the token was missing, already used, or from a different site name than `TURNSTILE_HOSTNAMES`. Send the form again from `https://lightical.com`. Do not test this production script from a file on your computer.
- “Sorry, your message could not be sent” usually means a setting or a Google permission. Run `checkConfiguration` again, and in Apps Script open **Executions** to read the error. After a code or settings change, deploy a **New version** of the same web app.
- The form’s spam check failed to load: the Turnstile widget’s allowed hostnames in Cloudflare must include `lightical.com`. That list is separate from `TURNSTILE_HOSTNAMES`.

## What the script refuses

- A honeypot field that a person does not see (`website`, or a few other common bot fields).
- A name, email, organization, or message that is empty, the wrong type, or longer than the form allows. The message must be at least 10 characters.
- A Turnstile token that Cloudflare does not accept, a token whose action is not `contact`, or a token issued for a hostname you did not list.
- Anything when the secret, the hostname list, or both destinations are missing.

The script does not know the visitor’s IP address (Google calls it, not the visitor), so it does not send an IP address to Cloudflare. Hostname and action are still required.
