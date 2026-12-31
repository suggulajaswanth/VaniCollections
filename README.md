# Vani Collections

A customer order-details form and password-protected admin dashboard. The frontend is a Vite/React app; Vercel serves the static build and the `api/` serverless functions. Order records are stored in Neon Postgres, and customer image uploads are stored in Vercel Blob.

## Local development

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env.local` and add your Neon connection string, a strong admin password, and Vercel Blob read/write token.
3. Run the frontend: `npm run dev`

The Vite dev server serves the frontend only; its `/api` endpoints are Vercel serverless functions. To test the complete stack locally, link the project with the Vercel CLI (`vercel link`) and run `vercel dev` instead of `npm run dev`. The database schema must be initialized before the first submission.

## Deploy to Vercel

1. Push this repository to your Git provider and import it into Vercel. The checked-in `vercel.json` configures Vite's `dist` output directory.
2. In Vercel Storage, create a **Neon Postgres** database and a **Blob** store. Connect both to this Vercel project. Vercel/Neon provides `DATABASE_URL`; the Blob integration provides `BLOB_READ_WRITE_TOKEN`.
3. Add `ADMIN_PASSWORD` as a Vercel environment variable for Production (and Preview if you need admin access in preview deployments). Use a unique, long random value. Do not expose the password using a `VITE_` environment variable.
4. Run `schema.sql` against the connected Neon database, using the Neon SQL editor or `psql`. It creates the `orders` table and adds any missing columns, including the customer edit-code hash column required by order editing.
5. Deploy or redeploy. Open the customer page to submit orders. Select **Admin** in the header to sign in with `ADMIN_PASSWORD` and browse all submissions and uploaded images.

Vercel Blob uploads use short-lived client upload tokens. Only JPG, PNG, WebP, and HEIC images up to 4 MB each are accepted; customers can submit up to 8 saree photos and one payment screenshot. Blob files are public-read so the admin dashboard can display the images; avoid uploading unrelated sensitive content.

## Order data

Each `orders` row stores the receiver's name, mobile number, address, city, state, six-digit PIN, an array of saree image URLs, a payment screenshot URL, approval status, tracking ID, package weight in grams, a hashed customer edit code, and its submission timestamp. Admin access is protected by `ADMIN_PASSWORD`; only authorized requests can list and update orders. Customer submissions are validated server-side. A customer receives a private edit code after submitting and can use it with the order number to edit the order while it is pending review; the raw edit code is never stored in the database. Admins can download the supplied `ArticleDetails` bulk workbook for approved orders on the selected day; an order is included only when its tracking ID and package weight are saved. Sender name and company name are populated with the configured Vani Collections values.

## Scripts

- `npm run dev` — local Vite frontend
- `vercel dev` — Vercel frontend plus local serverless functions
- `npm run build` — TypeScript check and production frontend build
- `npm run lint` — ESLint
- `npm run preview` — preview the production frontend build
