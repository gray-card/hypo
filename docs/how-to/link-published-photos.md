---
title: Photos, publishing and Spaces
description: Edit photographs, link copies, publish to several apps and work in a private space.
---

# Photos, publishing and Spaces

Sign in to Hypo with an Atmosphere account. If you have used an earlier release, sign out and sign in again to grant the new permissions. You need a PDS that supports Spaces for the private features.

## Edit an image

1. Open **Photos**. Search by gallery title, description or service. Open an image to see where it was posted. To upload a file directly to your public Hypo profile, choose **+** and then **Upload photo to my Hypo profile**.
2. **Sources** shows images from your other apps that you haven’t added to Hypo. To find a specific post, open **Find photos by link** and paste a Bluesky URL or AT-URI. Hypo looks for images in the public record.
3. Choose **Add and edit** on the image. This publishes a reference with its caption and alt text to your repository. Only add photographs you have permission to share. The source still hosts the file, so a deleted source may leave the reference without an image.
4. Edit alt text, camera, lens, exposure or other details. Choose **Save changes**. A replacement file for a referenced image is stored in your account. Your own original Grain photos continue to use Grain records.
5. To group images, use **Select photos**, choose the photos, then **Add to gallery**. Hypo galleries can include different sources. **Galleries** also lets you create a new gallery from files in Hypo or Grain.

Your public profile shows unfiled photos under **Photos**. Search, exposure charts, gear, date, location and workflow filters also apply to these photos. Open a gallery to step through its matching images.

## Publish or share processing notes

Open a photo in **Photos** or **Galleries** and choose **Share photo**. To share a Grain photo on Bluesky, select **Bluesky** and the handle you want to post from. Leave Grain off unless you also want a new Grain gallery. You can select several handles or **All accounts** separately for each service.

For several photos, choose **Select photos** and then **Post selected**. For files on your device or a post without photos, start with **+** in Photos. Choose a shoot or process to include. Review the preview for each service, including any locations or notes you choose to share.

Choose a format or write a [Liquid](https://shopify.github.io/liquid/) template. Open **Available Liquid fields** to see the values for the selected photograph and records. For instance, this format omits absent fields.

```liquid
{{ camera }} {{ lens }}
{% if iso != blank %}ISO {{ iso }}{% endif %}
{% if film != blank %}{{ film }}{% endif %}
{{ development }}
{{ digitization }}
{{ printing }}
```

You can use `{{ records.digitizeSession.software }}`, `{{ service }}` or `{{ selected[0].notes }}` to tailor the result. Templates allow fields, filters and conditions. Use the book icon to save a named format in this browser for this account.

Choose Bluesky, Zeens or Grain. Add separate text for each destination. Bluesky and Zeens allow up to four images in this composer and 300 characters within 3,000 UTF-8 bytes. Select the film option for a film post on Zeens. Grain requires images and a title. Opt in to include camera and exposure data with new Grain photos, as Zeens image metadata, or as per-image Flashes EXIF records on Bluesky. Check the final text and counts before confirming publication. The public records are created together. If the connection fails during a write, check your repository before retrying.

## Review duplicate photos

When posting to multiple services from one account, Hypo records which copies represent the same photograph. Choose the link icon in **Photos** to review identical files. **Compare appearance** downloads the images for local comparison. Check similar compositions and adjacent frames carefully. Swap the primary photo, skip a pair, accept each match or **Accept all**.

Hypo checks older posts in the current library, including photos you haven’t added to Hypo. Accepting a match adds public references for those photos.

## Share a photo from another account

Open the photo, choose **Share photo**, and select the service and account. After the post succeeds, Hypo saves the connection in a personal Space on the library account’s server. Open the same library on another device to see the destination under **Posted on**. The post itself is public. The server can read the private link.

If the server lacks Spaces support, the link stays in this browser. Clearing site data can remove it. Refresh **Photos** on this device to try again. If Hypo asks for permission, sign in again.

To show a single connection on your public profile, choose **Make public** beside that destination and confirm. **Remove public link** removes the association from your public repository. The posts remain, and other services may retain copies of the link.

To choose a pair yourself, use **Select photos**, select both images and choose **Link copies**. The primary provides the profile image and editing record. **Linked copies** lets you unlink a pair without deleting either original.

## Work in a space

Open **Photos → Spaces**. Choose **Create personal space** for a Hypo space or choose a Grain private account or group space that your PDS lists. The Grain setup links open the provider’s [group creation](https://grain.social/groups) and [private account](https://grain.social/settings/private) controls. Enter a group DID to open a group pool before your first post. Manage followers and group membership on Grain. Hypo reads your own contributions. Choose **Upload to space**, select files and enter the gallery details. Review the destination before publishing. A template can use the selected file’s EXIF. Choose whether to include separate camera, lens and exposure records. Open an image there to edit alt text or exposure metadata.

Space access is membership-based. Your PDS and authorized applications may read the records. Space writes stay separate from public posts, public duplicate links and the public profile. Space management requires provider support. The [Space declaration](https://hypo.graycard.app/lexicons/app.graycard.gallery.space.json) ships separately from the record schemas because the pinned Panproto CLI does not parse Space definitions.

## Link published photos to work

Suppose you posted four scans to Bluesky and want to identify the third scan as frame 12. Hypo can save that association in your own repository even if you have no Grain account. The image stays in the original post.

1. Open the roll and choose **Linked photos** on frame 12. You can also start from the roll itself, a shoot in **Sessions**, or an active workflow.
2. Choose **Browse my Bluesky posts**, or paste a Bluesky post URL and choose **Find photos**. You can also paste the AT-URI of a record containing an image blob.
3. Check the author, especially for quoted posts. Select the third image and choose **Link selected photos**.
4. Reopen **Linked photos** and choose **Show image** to check the association. **Open source** opens the publication.

Each [photo link](../reference/lexicons/app.graycard.photo.link.md) is public. It identifies the publication, its observed revision, the image position and blob, and the Hypo record you chose. If your account predates photo links, you may need to sign in again to grant the new write permission.

## Review metadata

Choose **Review metadata**. Hypo looks for camera and exposure information in Zeens and Flashes records and for labeled fields in captions. Check whether a suggestion applies to the entire post or to a particular image position. A scan's EXIF may describe the scanner or copy camera.

Choose **Use** beside a value, type a correction, or leave the field unchanged. Check the proposed changes before saving. Only the values you accept or enter and their provenance go into the public link. Search **Sessions** for a saved camera, film stock, or developer to find related work.

## Repair or remove a link

If an author reorders the images, Hypo can recognize the same blob at a unique new position. If it cannot identify the image, it keeps the link for review. Choose **Relink**, select the replacement, and choose **Confirm replacement**. Review the retained metadata against the new source.

**Remove link** deletes only this association. The source post, existing Grain capture and workflow links, and other links to the image remain intact.
