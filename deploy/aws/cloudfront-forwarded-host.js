// CloudFront Function (viewer request), attached to the /api/* behavior.
//
// The API works out the public hostname from X-Forwarded-Host (falling back to
// Host). It uses it for Clerk's proxy (/api/__clerk) and for invitation links.
// CloudFront replaces Host with the ALB's name, so pass the viewer's host on.
function handler(event) {
  var request = event.request;
  var host = request.headers.host && request.headers.host.value;
  if (host) {
    request.headers['x-forwarded-host'] = { value: host };
  }
  return request;
}
