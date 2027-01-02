<?php
/**
 * Plugin Name: A4K Members Batch
 * Description: 一次查多位會員的基本資料與方案，供 app 的 Token 管理頁使用（伺服器對伺服器）。
 * Version:     1.0.0
 *
 * 上線位置：wp-content/mu-plugins/a4k-members-batch.php
 *
 * 為什麼需要：Token 管理頁原本對每位會員各呼叫一次 validate_session，
 * 近百個請求同時佔滿 PHP worker，讀取約 23 秒，也會拖慢整個網站。
 *
 * POST /wp-json/custom/v1/members   { "userIds": [1, 2, 3] }   一次最多 200 位
 * 需 X-A4K-Service-Token。回傳 { "members": [ { "user": {...}, "subscription": {...} } ] }，
 * 格式與 validate_session 相同；查不到的帳號不會出現在結果中。
 *
 * 相依 a4k-membership-v2.php（線上檔名 a4kmembershipv2.php）提供的函式。
 *
 * @package AI4Kingdom
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const A4K_MEMBERS_BATCH_MAX = 200;

function a4k_members_batch_permission( WP_REST_Request $request ) {
	if ( function_exists( 'a4k_is_service_request' ) && a4k_is_service_request( $request ) ) {
		return true;
	}
	return new WP_Error( 'a4k_forbidden', 'A valid service token is required.', array( 'status' => 403 ) );
}

function a4k_members_batch_handler( WP_REST_Request $request ) {
	$input = $request->get_param( 'userIds' );
	if ( ! is_array( $input ) || count( $input ) > A4K_MEMBERS_BATCH_MAX ) {
		return new WP_Error(
			'a4k_bad_request',
			'userIds must be a list of at most ' . A4K_MEMBERS_BATCH_MAX . ' ids.',
			array( 'status' => 400 )
		);
	}

	$ids = array();
	foreach ( $input as $id ) {
		if ( is_scalar( $id ) && ctype_digit( (string) $id ) && (int) $id > 0 ) {
			$ids[ (int) $id ] = true;
		}
	}
	$ids = array_keys( $ids );

	// 一次載入所有使用者，之後 get_user_by 直接讀快取
	cache_users( $ids );

	$members = array();
	foreach ( $ids as $id ) {
		$user = get_user_by( 'id', $id );
		if ( ! $user ) {
			continue;
		}
		$payload   = a4k_session_payload( $user );
		$members[] = array(
			'user'         => $payload['user'],
			'subscription' => $payload['subscription'],
		);
	}

	return a4k_session_response( array( 'members' => $members ) );
}

add_action(
	'rest_api_init',
	function () {
		register_rest_route(
			'custom/v1',
			'/members',
			array(
				'methods'             => 'POST',
				'permission_callback' => 'a4k_members_batch_permission',
				'callback'            => 'a4k_members_batch_handler',
			)
		);
	}
);
