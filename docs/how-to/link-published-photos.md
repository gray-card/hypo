---
title: Link published photos
description: Connect a photo from Bluesky, Zeens, or Grain to a roll, frame, shoot, or workflow.
---

# Link published photos

Suppose you posted four scans to Bluesky and want to identify the third scan as frame 12. Hypo can save that association in your own repository even if you have no Grain account. The image stays in the original post.

1. Open the roll and choose **Linked photos** on frame 12. You can also start from the roll itself, a shoot in **Sessions**, or an active workflow.
2. Choose **Browse my Bluesky posts**, or paste a Bluesky post URL and choose **Find photos**. You can also paste an AT-URI for an `app.bsky.feed.post`, `app.zeens.post`, or `social.grain.photo` record.
3. Check the author, especially for quoted posts. Select the third image and choose **Link selected photos**.
4. Reopen **Linked photos** and choose **Show image** to check the association. **Open source** opens the publication.

Each [photo link](../reference/lexicons/app.graycard.photo.link.md) is public. It identifies the publication, its observed revision, the image position and blob, and the Hypo record you chose. If your account predates photo links, you may need to sign in again to grant the new write permission.

## Review metadata

Choose **Review metadata**. Hypo looks for camera and exposure information in Zeens and Flashes records and for labeled fields in captions. Check whether a suggestion applies to the entire post or to a particular image position. A scan's EXIF may describe the scanner or copy camera.

Choose **Use** beside a value, type a correction, or leave the field unchanged. Check the proposed changes before saving. Only the values you accept or enter and their provenance go into the public link. Search **Sessions** for a saved camera, film stock, or developer to find related work.

## Repair or remove a link

If an author reorders the images, Hypo can recognize the same blob at a unique new position. If it cannot identify the image, it keeps the link for review. Choose **Relink**, select the replacement, and choose **Confirm replacement**. Review the retained metadata against the new source.

**Remove link** deletes only this association. The source post, existing Grain capture and workflow links, and other links to the image remain intact.
