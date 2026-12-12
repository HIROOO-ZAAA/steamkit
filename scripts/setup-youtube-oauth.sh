#!/bin/bash
# YouTube OAuth setup script for StreamKit

PROJECT_ID=$(gcloud config get-value project)
SA_NAME="streamkit-youtube-sa"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

echo "Creating service account..."
gcloud iam service-accounts create ${SA_NAME} --display-name "StreamKit YouTube Service Account"

echo "Granting permissions..."
gcloud projects add-iam-policy-binding ${PROJECT_ID} --member="serviceAccount:${SA_EMAIL}" --role="roles/owner"

gcloud iam service-accounts add-iam-policy-binding ${SA_EMAIL} --member="serviceAccount:${SA_EMAIL}" --role="roles/iam.serviceAccountUser"

echo "Generating key file..."
gcloud iam service-accounts keys create ~/streamkit-youtube-sa.json --iam-account=${SA_EMAIL}

echo "Opening Google Cloud Console..."

echo "
=== Next steps in Google Cloud Console ===
1. Visit: https://console.cloud.google.com/
2. Project: ${PROJECT_ID}
3. APIs & Services → Credentials → Create OAuth client ID
4. Application type: Web application
5. Name: StreamKit YouTube Live
6. Authorized redirect URIs:
   - http://localhost:3000/api/auth/youtube/callback
   - https://yourdomain.com/api/auth/youtube/callback (for prod)
7. Save → copy Client ID and Client Secret
8. OAuth consent screen → add test users (your Google account email)
9. Enable YouTube Data API v3 and YouTube Live Streaming API

After getting credentials, run:
export GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
export GOOGLE_CLIENT_SECRET=your-client-secret
export NEXT_PUBLIC_GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID
export NEXT_PUBLIC_GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/youtube/callback

Then I'll update .env.local for you.
"